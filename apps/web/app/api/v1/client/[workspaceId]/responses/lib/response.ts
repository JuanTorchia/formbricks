import "server-only";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponseWithQuotaFull } from "@formbricks/types/quota";
import { TResponse, TResponseInput, ZResponseInput } from "@formbricks/types/responses";
import {
  buildClientResponse,
  createResponseWithQuotaEvaluation as createClientResponseWithQuotaEvaluation,
} from "@/app/api/client/[workspaceId]/responses/lib/response";
import { handleClientResponseCreateError } from "@/app/api/client/[workspaceId]/responses/lib/response-error";
import { buildPrismaResponseData } from "@/app/api/v1/lib/utils";
import { assertDisplayOwnership } from "@/lib/display/service";
import { getOrganization } from "@/lib/organization/service";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { validateInputs } from "@/lib/utils/validate";
import { QuotaEvaluationContext } from "@/modules/ee/quotas/lib/evaluation-service";
import { getContactByUserId } from "./contact";

export const responseSelection = {
  id: true,
  createdAt: true,
  updatedAt: true,
  surveyId: true,
  finished: true,
  data: true,
  meta: true,
  ttc: true,
  variables: true,
  contactAttributes: true,
  singleUseId: true,
  language: true,
  displayId: true,
  endingId: true,
  contact: {
    select: {
      id: true,
      attributes: {
        select: { attributeKey: true, value: true },
      },
    },
  },
  tags: {
    select: {
      tag: {
        select: {
          id: true,
          createdAt: true,
          updatedAt: true,
          name: true,
          workspaceId: true,
        },
      },
    },
  },
} satisfies Prisma.ResponseSelect;

export const createResponseWithQuotaEvaluation = async (
  responseInput: TResponseInput
): Promise<TResponseWithQuotaFull> => {
  return await createResponseWithQuotaEvaluationInternal(responseInput);
};

export const createExampleResponseWithQuotaEvaluation = async (
  responseInput: TResponseInput,
  options: TResponsePersistenceOptions
): Promise<TResponseWithQuotaFull> => {
  const { tx, context } = options;

  if (!tx || !context) {
    throw new InvalidInputError("Caller-owned transaction and persistence context must be provided together");
  }

  if (responseInput.userId) {
    throw new InvalidInputError("A persistence context does not support contact-linked responses");
  }
  if (
    context.workspaceId !== responseInput.workspaceId ||
    context.quotaEvaluation.survey.id !== responseInput.surveyId ||
    context.quotaEvaluation.survey.workspaceId !== responseInput.workspaceId ||
    context.quotaEvaluation.quotas.some((quota) => quota.surveyId !== responseInput.surveyId)
  ) {
    throw new InvalidInputError("Persistence context does not match the response");
  }

  return await createResponseWithQuotaEvaluationInternal(responseInput, options);
};

const createResponseWithQuotaEvaluationInternal = async (
  responseInput: TResponseInput,
  options?: TResponsePersistenceOptions
): Promise<TResponseWithQuotaFull> => {
  const tx = options?.tx;
  const context = options?.context;

  return await createClientResponseWithQuotaEvaluation(
    responseInput,
    (input, transaction) => createResponseInternal(input, transaction, context),
    tx && context
      ? {
          tx,
          quotaEvaluationContext: context.quotaEvaluation,
        }
      : undefined
  );
};

interface TResponsePersistenceContext {
  workspaceId: string;
  quotaEvaluation: QuotaEvaluationContext;
}

interface TResponsePersistenceOptions {
  tx: Prisma.TransactionClient;
  context: TResponsePersistenceContext;
}

export const createResponse = async (
  responseInput: TResponseInput,
  tx: Prisma.TransactionClient
): Promise<TResponse> => await createResponseInternal(responseInput, tx);

const createResponseInternal = async (
  responseInput: TResponseInput,
  tx: Prisma.TransactionClient,
  context?: TResponsePersistenceContext
): Promise<TResponse> => {
  validateInputs([responseInput, ZResponseInput]);

  const { workspaceId, userId, finished, ttc: initialTtc } = responseInput;

  try {
    let contact: { id: string; attributes: TContactAttributes } | null = null;

    if (context) {
      if (context.workspaceId !== workspaceId) {
        throw new ResourceNotFoundError("workspace", workspaceId);
      }
    } else {
      const organizationId = await getOrganizationIdFromWorkspaceId(workspaceId);
      const organization = await getOrganization(organizationId);
      if (!organization) {
        throw new ResourceNotFoundError("Organization", organizationId);
      }
    }

    if (userId) {
      contact = await getContactByUserId(workspaceId, userId);
    }

    const ttc = initialTtc ? (finished ? calculateTtcTotal(initialTtc) : initialTtc) : {};

    if (responseInput.displayId) {
      await assertDisplayOwnership(
        responseInput.displayId,
        workspaceId,
        responseInput.surveyId,
        contact?.id ?? null,
        tx
      );
    }

    const prismaData = buildPrismaResponseData(
      { ...responseInput, createdAt: undefined, updatedAt: undefined },
      contact,
      ttc
    );

    const prismaClient = tx ?? prisma;

    const responsePrisma = await prismaClient.response.create({
      data: prismaData,
      select: responseSelection,
    });

    return buildClientResponse(responsePrisma, contact);
  } catch (error) {
    return handleClientResponseCreateError(error, responseInput.displayId);
  }
};
