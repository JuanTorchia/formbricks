import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError } from "@formbricks/types/errors";

const WORKSPACE_ID = "atomicity_test_workspace";
const SURVEY_ID = "atomicity_test_survey";

const mocks = vi.hoisted(() => {
  const action = vi.fn((handler) => handler);

  return {
    action,
    addTagToRespone: vi.fn(),
    checkAuthorizationUpdated: vi.fn(),
    createResponseWithQuotaEvaluation: vi.fn(),
    generateExampleResponseDataset: vi.fn(),
    getResponseCountBySurveyId: vi.fn(),
    getSurvey: vi.fn(),
  };
});

vi.mock("@/lib/utils/action-client", () => ({
  authenticatedActionClient: {
    inputSchema: vi.fn(() => ({ action: mocks.action })),
  },
}));

vi.mock("@/lib/utils/action-client/action-client-middleware", () => ({
  checkAuthorizationUpdated: mocks.checkAuthorizationUpdated,
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  withAuditLogging: vi.fn((_event, _resource, handler) => handler),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(async () => ({ allowed: true })),
}));

vi.mock("@/lib/ai/service", () => ({
  assertOrganizationAIConfigured: vi.fn(async () => undefined),
}));

vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromSurveyId: vi.fn(async () => "atomicity_test_organization"),
  getWorkspaceIdFromSurveyId: vi.fn(async () => WORKSPACE_ID),
}));

vi.mock(
  "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses",
  () => ({
    generateExampleResponseDataset: mocks.generateExampleResponseDataset,
    toExampleResponseInput: vi.fn(
      (_surveyId: string, _workspaceId: string, item: { marker: number }, displayId: string) => ({
        marker: item.marker,
        displayId,
      })
    ),
  })
);

vi.mock("@/app/api/v1/client/[workspaceId]/responses/lib/response", () => ({
  createResponseWithQuotaEvaluation: mocks.createResponseWithQuotaEvaluation,
}));

vi.mock("@/lib/tagOnResponse/service", () => ({
  addTagToRespone: mocks.addTagToRespone,
}));

vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: mocks.getResponseCountBySurveyId,
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: mocks.getSurvey,
  updateSurvey: vi.fn(),
}));

vi.mock(
  "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/emailTemplate",
  () => ({ getEmailTemplateHtml: vi.fn() })
);
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: vi.fn() }));
vi.mock("@/lib/utils/file-conversion", () => ({ convertToCsv: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/contacts", () => ({ generatePersonalLinks: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: vi.fn() }));
vi.mock("@/modules/ee/whitelabel/email-customization/lib/organization", () => ({
  getOrganizationLogoUrl: vi.fn(),
}));
vi.mock("@/modules/email", () => ({ sendEmbedSurveyPreviewEmail: vi.fn() }));
vi.mock("@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey", () => ({
  deleteResponsesAndDisplaysForSurvey: vi.fn(),
}));

const { generateExampleResponsesAction } =
  await import("@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/actions");

const invoke = (userId = "atomicity_test_user") =>
  (
    generateExampleResponsesAction as unknown as (args: {
      ctx: { user: { id: string } };
      parsedInput: { surveyId: string };
    }) => Promise<{ createdCount: number }>
  )({
    ctx: { user: { id: userId } },
    parsedInput: { surveyId: SURVEY_ID },
  });

const counts = async () => ({
  responses: await prisma.response.count({ where: { surveyId: SURVEY_ID } }),
  displays: await prisma.display.count({ where: { surveyId: SURVEY_ID } }),
  tags: await prisma.tag.count({ where: { workspaceId: WORKSPACE_ID } }),
  tagLinks: await prisma.tagsOnResponses.count({
    where: { response: { surveyId: SURVEY_ID } },
  }),
});

describe("AI example response batch atomicity", () => {
  beforeEach(async () => {
    vi.clearAllMocks();

    await prisma.organization.upsert({
      where: { id: "atomicity_test_organization" },
      create: {
        id: "atomicity_test_organization",
        name: "Atomicity test",
        workspaces: {
          create: {
            id: WORKSPACE_ID,
            name: "Atomicity test",
            surveys: {
              create: {
                id: SURVEY_ID,
                name: "Atomicity baseline",
                type: "link",
              },
            },
          },
        },
      },
      update: {},
    });

    await prisma.response.deleteMany({ where: { surveyId: SURVEY_ID } });
    await prisma.display.deleteMany({ where: { surveyId: SURVEY_ID } });
    await prisma.tag.deleteMany({ where: { workspaceId: WORKSPACE_ID } });

    mocks.checkAuthorizationUpdated.mockResolvedValue(undefined);
    mocks.getSurvey.mockResolvedValue({
      id: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      archivedAt: null,
    });
    mocks.getResponseCountBySurveyId.mockImplementation(
      async () => await prisma.response.count({ where: { surveyId: SURVEY_ID } })
    );
    mocks.generateExampleResponseDataset.mockResolvedValue({
      responses: [1, 2, 3, 4].map((marker) => ({
        marker,
        createdAt: new Date(`2026-07-${20 + marker}T12:00:00.000Z`),
      })),
      displays: [],
      tagName: "AI-generated example response",
    });

    let createAttempt = 0;
    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async ({ marker, displayId }: { marker: number; displayId: string }) => {
        createAttempt += 1;
        if (createAttempt === 3) {
          throw new Error("INJECTED_RESPONSE_3_FAILURE");
        }

        return await prisma.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        });
      }
    );
    mocks.addTagToRespone.mockImplementation(
      async (responseId: string, tagId: string) =>
        await prisma.tagsOnResponses.create({ data: { responseId, tagId } })
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test("a failure on response 3 leaves a partial dataset and blocks retry", async () => {
    await expect(invoke()).rejects.toThrow("INJECTED_RESPONSE_3_FAILURE");

    expect(await counts()).toEqual({
      responses: 2,
      displays: 3,
      tags: 1,
      tagLinks: 2,
    });

    await expect(invoke()).rejects.toThrow(OperationNotAllowedError);
    expect(mocks.generateExampleResponseDataset).toHaveBeenCalledTimes(1);
    expect(await counts()).toEqual({
      responses: 2,
      displays: 3,
      tags: 1,
      tagLinks: 2,
    });
  });

  test("two different users both generate, then one fails at the concurrent tag upsert", async () => {
    let releaseCountReads: (() => void) | undefined;
    const bothCountsRead = new Promise<void>((resolve) => {
      releaseCountReads = resolve;
    });
    let countReads = 0;

    mocks.getResponseCountBySurveyId.mockImplementation(async () => {
      const count = await prisma.response.count({ where: { surveyId: SURVEY_ID } });
      countReads += 1;
      if (countReads === 2) {
        releaseCountReads?.();
      }
      await bothCountsRead;
      return count;
    });
    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async ({ marker, displayId }: { marker: number; displayId: string }) =>
        await prisma.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        })
    );

    const results = await Promise.allSettled([
      invoke("atomicity_test_user_a"),
      invoke("atomicity_test_user_b"),
    ]);

    expect(mocks.generateExampleResponseDataset).toHaveBeenCalledTimes(2);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejection = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejection?.reason).toMatchObject({ code: "P2002" });
    expect(await counts()).toEqual({
      responses: 4,
      displays: 4,
      tags: 1,
      tagLinks: 4,
    });
  });
});
