import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TContactAttributes } from "@formbricks/types/contact-attribute";
import { InvalidInputError } from "@formbricks/types/errors";
import type { TResponse } from "@formbricks/types/responses";
import type { TTag } from "@formbricks/types/tags";
import { normalizeResponseLanguage } from "@/lib/response/utils";
import {
  QuotaEvaluationContext,
  QuotaEvaluationInput,
  evaluateResponseQuotas,
} from "@/modules/ee/quotas/lib/evaluation-service";

type TQuotaEvaluationResponseInput = {
  surveyId: string;
  data: TResponse["data"];
  variables?: TResponse["variables"];
  language?: string;
};

interface TResponseTransactionOptions {
  tx: Prisma.TransactionClient;
  quotaEvaluationContext: QuotaEvaluationContext;
}

export const buildClientResponse = (
  responsePrisma: Omit<TResponse, "contact" | "tags"> & { tags: { tag: TTag }[] },
  contact: { id: string; attributes: TContactAttributes } | null
): TResponse => ({
  ...responsePrisma,
  contact: contact
    ? {
        id: contact.id,
        userId: contact.attributes.userId,
      }
    : null,
  tags: responsePrisma.tags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
});

export const createResponseWithQuotaEvaluation = async <TInput extends TQuotaEvaluationResponseInput>(
  responseInput: TInput,
  createResponse: (responseInput: TInput, tx: Prisma.TransactionClient) => Promise<TResponse>,
  options?: TResponseTransactionOptions
) => {
  if (options && (!options.tx || !options.quotaEvaluationContext)) {
    throw new InvalidInputError(
      "Caller-owned transaction and quota evaluation context must be provided together"
    );
  }

  const quotaEvaluationContext = options?.quotaEvaluationContext;
  // Canonicalize once so quota evaluation uses the same code persisted on the response (createResponse
  // canonicalizes the stored value via the same helper). Keeps a request internally consistent.
  const canonicalLanguage = normalizeResponseLanguage(responseInput.language) ?? undefined;
  const createResponseAndEvaluateQuotas = async (transaction: Prisma.TransactionClient) => {
    const response = await createResponse(responseInput, transaction);

    const quotaEvaluationBaseInput = {
      surveyId: responseInput.surveyId,
      responseId: response.id,
      data: responseInput.data,
      variables: responseInput.variables,
      language: canonicalLanguage,
      responseFinished: response.finished,
    };
    const quotaEvaluationInput: QuotaEvaluationInput = quotaEvaluationContext
      ? {
          ...quotaEvaluationBaseInput,
          tx: transaction,
          context: quotaEvaluationContext,
          onError: "throw",
        }
      : {
          ...quotaEvaluationBaseInput,
          tx: transaction,
        };

    const quotaResult = await evaluateResponseQuotas(quotaEvaluationInput);

    return {
      ...response,
      ...(quotaResult.quotaFull && { quotaFull: quotaResult.quotaFull }),
    };
  };

  return options?.tx
    ? await createResponseAndEvaluateQuotas(options.tx)
    : await prisma.$transaction(createResponseAndEvaluateQuotas);
};
