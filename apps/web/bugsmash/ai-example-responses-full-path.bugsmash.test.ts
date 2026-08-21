import { createId } from "@paralleldrive/cuid2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { getSurvey } from "@/lib/survey/service";
import * as quotaService from "@/modules/ee/quotas/lib/quotas";
import { evaluateQuotas } from "@/modules/ee/quotas/lib/utils";

const ORGANIZATION_ID = createId();
const WORKSPACE_ID = createId();
const SURVEY_ID = createId();
const QUESTION_ID = createId();

const mocks = vi.hoisted(() => {
  const action = vi.fn((handler) => handler);

  return {
    action,
    checkAuthorizationUpdated: vi.fn(),
    generateExampleResponseDataset: vi.fn(),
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

vi.mock(
  "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/example-responses",
  () => ({
    generateExampleResponseDataset: mocks.generateExampleResponseDataset,
    toExampleResponseInput: vi.fn(
      (surveyId: string, workspaceId: string, item: { marker: number }, displayId: string) => ({
        workspaceId,
        surveyId,
        userId: null,
        displayId,
        finished: true,
        data: { [QUESTION_ID]: `Synthetic answer ${item.marker.toString()}` },
        ttc: { [QUESTION_ID]: 1_000 },
        meta: { source: "example-generation" },
      })
    ),
  })
);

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

const invoke = () =>
  (
    generateExampleResponsesAction as unknown as (args: {
      ctx: { user: { id: string } };
      parsedInput: { surveyId: string };
    }) => Promise<{ createdCount: number }>
  )({
    ctx: { user: { id: createId() } },
    parsedInput: { surveyId: SURVEY_ID },
  });

describe("Bug Smash validation: complete example-response persistence path", () => {
  beforeAll(async () => {
    await prisma.organization.create({
      data: {
        id: ORGANIZATION_ID,
        name: "Bug Smash full path",
        workspaces: {
          create: {
            id: WORKSPACE_ID,
            name: "Bug Smash full path",
            surveys: {
              create: {
                id: SURVEY_ID,
                name: "Full path transaction validation",
                type: "link",
                questions: [],
                blocks: [
                  {
                    id: createId(),
                    name: "Main block",
                    elements: [
                      {
                        id: QUESTION_ID,
                        type: "openText",
                        headline: { default: "Tell us about your experience" },
                        required: true,
                        charLimit: {},
                        inputType: "text",
                        longAnswer: false,
                        buttonLabel: { default: "Next" },
                        placeholder: { default: "Your answer" },
                      },
                    ],
                  },
                ],
                quotas: {
                  create: {
                    name: "All generated responses",
                    limit: 2,
                    logic: {
                      connector: "and",
                      conditions: [
                        {
                          id: createId(),
                          leftOperand: { type: "element", value: QUESTION_ID },
                          operator: "isNotEmpty",
                        },
                      ],
                    },
                    action: "continueSurvey",
                    countPartialSubmissions: false,
                  },
                },
              },
            },
          },
        },
      },
    });

    mocks.checkAuthorizationUpdated.mockResolvedValue(undefined);
    mocks.generateExampleResponseDataset.mockResolvedValue({
      responses: Array.from({ length: 20 }, (_, index) => ({
        marker: index + 1,
        createdAt: new Date(Date.UTC(2026, 6, index + 1, 12)),
      })),
      displays: Array.from({ length: 6 }, (_, index) => ({
        createdAt: new Date(Date.UTC(2026, 5, index + 20, 12)),
      })),
      tagName: "AI-generated example response",
    });
  });

  afterAll(async () => {
    await prisma.organization.delete({ where: { id: ORGANIZATION_ID } });
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.response.deleteMany({ where: { surveyId: SURVEY_ID } });
    await prisma.display.deleteMany({ where: { surveyId: SURVEY_ID } });
    await prisma.tag.deleteMany({ where: { workspaceId: WORKSPACE_ID } });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("persists the production-sized dataset through real response, quota, ownership, and tag services", async () => {
    const survey = await getSurvey(SURVEY_ID);
    const quotas = await quotaService.getQuotas(SURVEY_ID);
    expect(survey).not.toBeNull();
    expect(quotas).toHaveLength(1);
    expect(
      evaluateQuotas(survey!, { [QUESTION_ID]: "Synthetic answer" }, {}, quotas).passedQuotas
    ).toHaveLength(1);

    await expect(invoke()).resolves.toEqual({ createdCount: 20 });

    expect(await prisma.response.count({ where: { surveyId: SURVEY_ID } })).toBe(20);
    expect(await prisma.display.count({ where: { surveyId: SURVEY_ID } })).toBe(26);
    expect(await prisma.tag.count({ where: { workspaceId: WORKSPACE_ID } })).toBe(1);
    expect(
      await prisma.tagsOnResponses.count({
        where: { response: { surveyId: SURVEY_ID } },
      })
    ).toBe(20);
    expect(await prisma.responseQuotaLink.count({ where: { response: { surveyId: SURVEY_ID } } })).toBe(20);
    expect(
      await prisma.responseQuotaLink.count({
        where: { response: { surveyId: SURVEY_ID }, status: "screenedIn" },
      })
    ).toBe(2);
    expect(
      await prisma.responseQuotaLink.count({
        where: { response: { surveyId: SURVEY_ID }, status: "screenedOut" },
      })
    ).toBe(18);
  });

  test("rolls back the complete batch when a real quota-link write fails", async () => {
    const existingTag = await prisma.tag.create({
      data: {
        workspaceId: WORKSPACE_ID,
        name: "AI-generated example response",
      },
    });
    const loadQuotas = quotaService.loadQuotas;
    vi.spyOn(quotaService, "loadQuotas").mockImplementationOnce(async (...args) => {
      const quotas = await loadQuotas(...args);
      return quotas.map((quota) => ({ ...quota, id: createId() }));
    });

    await expect(invoke()).rejects.toMatchObject({ code: "P2003" });

    expect(await prisma.response.count({ where: { surveyId: SURVEY_ID } })).toBe(0);
    expect(await prisma.display.count({ where: { surveyId: SURVEY_ID } })).toBe(0);
    expect(
      await prisma.tag.findMany({
        where: { workspaceId: WORKSPACE_ID },
        select: { id: true },
      })
    ).toEqual([{ id: existingTag.id }]);
    expect(
      await prisma.tagsOnResponses.count({
        where: { response: { surveyId: SURVEY_ID } },
      })
    ).toBe(0);
    expect(await prisma.responseQuotaLink.count({ where: { response: { surveyId: SURVEY_ID } } })).toBe(0);
  });
});
