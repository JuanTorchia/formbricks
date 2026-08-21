import { createId } from "@paralleldrive/cuid2";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { OperationNotAllowedError } from "@formbricks/types/errors";

const ORGANIZATION_ID = createId();
const WORKSPACE_ID = createId();
const SURVEY_ID = createId();

const mocks = vi.hoisted(() => {
  const action = vi.fn((handler) => handler);

  return {
    action,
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
  getOrganizationIdFromSurveyId: vi.fn(async () => ORGANIZATION_ID),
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
  createExampleResponseWithQuotaEvaluation: mocks.createResponseWithQuotaEvaluation,
}));

vi.mock("@/lib/response/service", () => ({
  getResponseCountBySurveyId: mocks.getResponseCountBySurveyId,
}));

vi.mock("@/lib/survey/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/survey/service")>()),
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

const invoke = (userId = "bugsmash_user") =>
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

describe("Bug Smash baseline: AI example response batch atomicity", () => {
  beforeEach(async () => {
    vi.clearAllMocks();

    await prisma.organization.upsert({
      where: { id: ORGANIZATION_ID },
      create: {
        id: ORGANIZATION_ID,
        name: "Bug Smash",
        workspaces: {
          create: {
            id: WORKSPACE_ID,
            name: "Bug Smash",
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
    await prisma.survey.update({
      where: { id: SURVEY_ID },
      data: { archivedAt: null },
    });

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
      responses: Array.from({ length: 20 }, (_, index) => index + 1).map((marker) => ({
        marker,
        createdAt: new Date(`2026-07-${marker.toString().padStart(2, "0")}T12:00:00.000Z`),
      })),
      displays: [
        { createdAt: new Date("2026-07-19T12:00:00.000Z") },
        { createdAt: new Date("2026-07-20T12:00:00.000Z") },
      ],
      tagName: "AI-generated example response",
    });

    let createAttempt = 0;
    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async (
        { marker, displayId }: { marker: number; displayId: string },
        { tx }: { tx: Prisma.TransactionClient }
      ) => {
        createAttempt += 1;
        if (createAttempt === 3) {
          throw new Error("BUGSMASH_INJECTED_RESPONSE_3_FAILURE");
        }

        return await tx.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        });
      }
    );
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  test("rolls back the complete example dataset when response 3 fails and allows retry", async () => {
    await expect(invoke()).rejects.toThrow("BUGSMASH_INJECTED_RESPONSE_3_FAILURE");

    expect(await counts()).toEqual({
      responses: 0,
      displays: 0,
      tags: 0,
      tagLinks: 0,
    });

    await expect(invoke()).resolves.toEqual({ createdCount: 20 });
    expect(mocks.generateExampleResponseDataset).toHaveBeenCalledTimes(2);
    expect(await counts()).toEqual({
      responses: 20,
      displays: 22,
      tags: 1,
      tagLinks: 20,
    });
  });

  test("rolls back an expired persistence transaction and allows retry in the rate-limit-disabled harness", async () => {
    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async (
        { marker, displayId }: { marker: number; displayId: string },
        { tx }: { tx: Prisma.TransactionClient }
      ) => {
        if (marker === 3) {
          await new Promise((resolve) => setTimeout(resolve, 10_100));
        }

        return await tx.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        });
      }
    );

    await expect(invoke()).rejects.toMatchObject({ code: "P2028" });
    expect(await counts()).toEqual({
      responses: 0,
      displays: 0,
      tags: 0,
      tagLinks: 0,
    });

    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async (
        { marker, displayId }: { marker: number; displayId: string },
        { tx }: { tx: Prisma.TransactionClient }
      ) =>
        await tx.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        })
    );

    await expect(invoke()).resolves.toEqual({ createdCount: 20 });
    expect(await counts()).toEqual({
      responses: 20,
      displays: 22,
      tags: 1,
      tagLinks: 20,
    });
  }, 20_000);

  test("serializes two users after generation and rejects the second without partial writes", async () => {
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
      async (
        { marker, displayId }: { marker: number; displayId: string },
        { tx }: { tx: Prisma.TransactionClient }
      ) =>
        await tx.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        })
    );

    const results = await Promise.allSettled([invoke("bugsmash_user_a"), invoke("bugsmash_user_b")]);

    expect(mocks.generateExampleResponseDataset).toHaveBeenCalledTimes(2);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const rejection = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejection?.reason).toBeInstanceOf(OperationNotAllowedError);
    expect(await counts()).toEqual({
      responses: 20,
      displays: 22,
      tags: 1,
      tagLinks: 20,
    });
  });

  test("does not block a real response that arrives during example-batch persistence", async () => {
    let releasePersistence: (() => void) | undefined;
    const persistenceReleased = new Promise<void>((resolve) => {
      releasePersistence = resolve;
    });
    let markPersistencePaused: (() => void) | undefined;
    const persistencePaused = new Promise<void>((resolve) => {
      markPersistencePaused = resolve;
    });

    mocks.createResponseWithQuotaEvaluation.mockImplementation(
      async (
        { marker, displayId }: { marker: number; displayId: string },
        { tx }: { tx: Prisma.TransactionClient }
      ) => {
        if (marker === 3) {
          markPersistencePaused?.();
          await persistenceReleased;
        }

        return await tx.response.create({
          data: {
            surveyId: SURVEY_ID,
            displayId,
            finished: true,
            data: { marker },
          },
        });
      }
    );

    const generation = invoke();
    await persistencePaused;

    const realResponseInsert = prisma.response.create({
      data: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { source: "real respondent during persistence" },
      },
    });
    const insertOutcome = await Promise.race([
      realResponseInsert.then(() => "inserted" as const),
      new Promise<"blocked">((resolve) => setTimeout(() => resolve("blocked"), 1_000)),
    ]);

    releasePersistence?.();
    await expect(generation).resolves.toEqual({ createdCount: 20 });
    await realResponseInsert;

    expect(insertOutcome).toBe("inserted");
    expect(await counts()).toEqual({
      responses: 21,
      displays: 22,
      tags: 1,
      tagLinks: 20,
    });
  });

  test("rejects generated data when a real response arrives while the model is running", async () => {
    let releaseGeneration: (() => void) | undefined;
    const generationReleased = new Promise<void>((resolve) => {
      releaseGeneration = resolve;
    });
    let generationStarted: (() => void) | undefined;
    const modelIsRunning = new Promise<void>((resolve) => {
      generationStarted = resolve;
    });
    const generatedDataset = await mocks.generateExampleResponseDataset();

    mocks.generateExampleResponseDataset.mockImplementationOnce(async () => {
      generationStarted?.();
      await generationReleased;
      return generatedDataset;
    });

    const generation = invoke();
    await modelIsRunning;
    await prisma.response.create({
      data: {
        surveyId: SURVEY_ID,
        finished: true,
        data: { source: "real respondent" },
      },
    });
    releaseGeneration?.();

    await expect(generation).rejects.toBeInstanceOf(OperationNotAllowedError);
    expect(await counts()).toEqual({
      responses: 1,
      displays: 0,
      tags: 0,
      tagLinks: 0,
    });
  });

  test("rejects generated data when the survey is archived while the model is running", async () => {
    let releaseGeneration: (() => void) | undefined;
    const generationReleased = new Promise<void>((resolve) => {
      releaseGeneration = resolve;
    });
    let generationStarted: (() => void) | undefined;
    const modelIsRunning = new Promise<void>((resolve) => {
      generationStarted = resolve;
    });
    const generatedDataset = await mocks.generateExampleResponseDataset();

    mocks.generateExampleResponseDataset.mockImplementationOnce(async () => {
      generationStarted?.();
      await generationReleased;
      return generatedDataset;
    });

    const generation = invoke();
    await modelIsRunning;
    await prisma.survey.update({
      where: { id: SURVEY_ID },
      data: { archivedAt: new Date("2026-07-31T12:00:00.000Z") },
    });
    releaseGeneration?.();

    await expect(generation).rejects.toBeInstanceOf(OperationNotAllowedError);
    expect(await counts()).toEqual({
      responses: 0,
      displays: 0,
      tags: 0,
      tagLinks: 0,
    });
  });
});
