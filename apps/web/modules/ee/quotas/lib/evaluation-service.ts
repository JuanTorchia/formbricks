import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma, Response } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { InvalidInputError } from "@formbricks/types/errors";
import { TSurveyQuota } from "@formbricks/types/quota";
import { TSurvey } from "@formbricks/types/surveys/types";
import { toJsWorkspaceStateSurvey } from "@/lib/survey/client-utils";
import { getSurvey } from "@/lib/survey/service";
import { getQuotas } from "./quotas";
import { TQuotaErrorMode, evaluateQuotas, handleQuotas } from "./utils";

interface QuotaEvaluationBaseInput {
  surveyId: string;
  responseId: string;
  data: Response["data"];
  responseFinished: boolean;
  variables?: Response["variables"];
  language?: string;
}

export interface QuotaEvaluationContext {
  survey: TSurvey;
  quotas: TSurveyQuota[];
}

type BestEffortQuotaEvaluationInput = {
  tx?: Prisma.TransactionClient;
  context?: never;
  onError?: Extract<TQuotaErrorMode, "continue">;
};

type StrictQuotaEvaluationInput = {
  tx: Prisma.TransactionClient;
  context: QuotaEvaluationContext;
  onError: Extract<TQuotaErrorMode, "throw">;
};

export type QuotaEvaluationInput = QuotaEvaluationBaseInput &
  (BestEffortQuotaEvaluationInput | StrictQuotaEvaluationInput);

export interface QuotaEvaluationResult {
  quotaFull?: TSurveyQuota | null;
  shouldEndSurvey: boolean;
  refreshedResponse?: Response | null;
}

/**
 * Reusable common quota evaluation logic for all API versions
 * @param input - The quota evaluation input containing survey, response, and form data
 * @returns The quota evaluation result with quotaFull, shouldEndSurvey, and refreshedResponse
 */
export const evaluateResponseQuotas = async (input: QuotaEvaluationInput): Promise<QuotaEvaluationResult> => {
  const {
    surveyId,
    responseId,
    data,
    variables = {},
    language = "default",
    responseFinished = false,
    tx,
    context,
    onError = "continue",
  } = input;

  if ((context || onError === "throw") && (!tx || !context || onError !== "throw")) {
    throw new InvalidInputError(
      "Quota evaluation context, transaction, and strict error handling must be provided together"
    );
  }

  if (context) {
    if (context.survey.id !== surveyId || context.quotas.some((quota) => quota.surveyId !== surveyId)) {
      throw new InvalidInputError("Quota evaluation context does not match the survey");
    }
  }

  const prismaClient = tx ?? prisma;

  try {
    const quotas = context?.quotas ?? (await getQuotas(surveyId));

    if (!quotas || quotas.length === 0) {
      return { shouldEndSurvey: false };
    }

    const survey = context?.survey ?? (await getSurvey(surveyId));
    if (!survey) {
      return { shouldEndSurvey: false };
    }
    const isDefaultLanguage = survey.languages.find((lang) => lang.default)?.language.code === language;
    const result = evaluateQuotas(
      toJsWorkspaceStateSurvey(survey),
      data,
      variables,
      quotas,
      isDefaultLanguage ? "default" : language
    );

    const quotaFull =
      onError === "throw"
        ? await handleQuotas(surveyId, responseId, result, responseFinished, prismaClient, { onError })
        : await handleQuotas(surveyId, responseId, result, responseFinished, prismaClient);

    if (quotaFull && quotaFull.action === "endSurvey") {
      const refreshedResponse = await prismaClient.response.findUnique({
        where: { id: responseId },
      });

      return {
        quotaFull,
        shouldEndSurvey: true,
        refreshedResponse,
      };
    }

    return {
      quotaFull,
      shouldEndSurvey: false,
    };
  } catch (error) {
    logger.error({ error, responseId }, "Error evaluating quotas for response");
    if (onError === "throw") {
      throw error;
    }
    return { shouldEndSurvey: false };
  }
};
