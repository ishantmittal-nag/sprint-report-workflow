import axios, { AxiosResponse } from "axios";
import dotenv from "dotenv";
import constants from "./constants.json";
import { buildPageContent } from "./buildPageContent";


dotenv.config();

// ============================================================================
// TYPES
// ============================================================================

interface Sprint {
    id: number;
    name: string;
    startDate: string;
    endDate: string;
    goal?: string;
}

interface JiraIssue {
    key: string;
    fields: {
        status: { name: string };
        issuetype: { name: string };
        issuelinks: IssueLink[];
        [key: string]: unknown; // for dynamic customfield_10008
    };
}

interface IssueLink {
    type: {
        name: string;
        inward: string;
        outward: string;
    };
    inwardIssue?: LinkedIssue;
    outwardIssue?: LinkedIssue;
}

interface LinkedIssue {
    key: string;
    fields?: {
        issuetype?: { name: string };
    };
}

interface WorklogEntry {
    timeSpentSeconds: number;
    author?: { displayName: string };
    started: string;
}

interface WorklogResponse {
    worklogs: WorklogEntry[];
    total: number;
}

interface VelocityStatEntry {
    estimated?: { value: number; text: string };
    completed?: { value: number; text: string };
}

interface VelocityReportResponse {
    velocityStatEntries?: Record<string, VelocityStatEntry>;
}

interface FetchIssuesBody {
    jql: string;
    maxResults: number;
    fields: string[];
    nextPageToken?: string;
}

interface FetchIssuesResponse {
    issues: JiraIssue[];
    nextPageToken?: string;
}

interface WorklogResult {
    totalSeconds: number;
    authorHoursMap: Map<string, number>;
}

interface ProjectConfig {
    spaceKey: string;
    parentPageId: string;
    jiraProjectKey: string;
}

// ============================================================================
// CONSTANTS & CONFIG
// ============================================================================

const ACTIVE_PROJECT_KEY = constants.ACTIVE_PROJECT_KEY;
const JIRA_BOARD_ID = Number(process.env.JIRA_BOARD_ID) || constants.JIRA_BOARD_ID;
const STORY_POINTS_FIELD = constants.STORY_POINTS_FIELD;
const TEAM_SIZE_DEFAULT = constants.TEAM_SIZE_DEFAULT;
const INITIAL_NOTE_TEXT = constants.INITIAL_NOTE_TEXT;
const DONE_STATUSES = constants.DONE_STATUSES;
const ISSUE_TYPES = constants.ISSUE_TYPES;
const LINK_TYPE_PARENT = constants.LINK_TYPE_PARENT;
const REPORTS_HIERARCHY_MAP: Record<string, ProjectConfig> = {
    [ACTIVE_PROJECT_KEY]: {
        spaceKey: process.env.CONFLUENCE_SPACE_KEY || constants.CONFLUENCE_SPACE_KEY_FALLBACK,
        parentPageId: constants.PARENT_PAGE_ID,
        jiraProjectKey: ACTIVE_PROJECT_KEY
    }
};

// ============================================================================
// ENVIRONMENT INFRASTRUCTURE
// ============================================================================

const JIRA_BASE_URL = process.env.JIRA_BASE_URL!;
const JIRA_EMAIL = process.env.JIRA_EMAIL!;
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN!;
const JIRA_SITE_URL = process.env.JIRA_SITE_URL?.replace(/\/+$/, "");

const CONFLUENCE_BASE_URL = process.env.CONFLUENCE_BASE_URL?.replace(/\/+$/, "");
const CONFLUENCE_EMAIL = process.env.CONFLUENCE_EMAIL!;
const CONFLUENCE_API_TOKEN = process.env.CONFLUENCE_API_TOKEN!;

const targetConfig = REPORTS_HIERARCHY_MAP[ACTIVE_PROJECT_KEY];


if (!targetConfig) {
    console.error(` Setup Error: Project configuration profile "${ACTIVE_PROJECT_KEY}" does not exist.`);
    process.exit(1);
}

if (!JIRA_EMAIL || !JIRA_API_TOKEN || !CONFLUENCE_EMAIL || !CONFLUENCE_API_TOKEN) {
    console.error(" Critical Error: Missing authentication credentials in environment variables.");
    process.exit(1);
}

const jiraAuth = "Basic " + Buffer.from(`${JIRA_EMAIL}:${JIRA_API_TOKEN}`).toString("base64");
const confluenceAuth = "Basic " + Buffer.from(`${CONFLUENCE_EMAIL}:${CONFLUENCE_API_TOKEN}`).toString("base64");

// ============================================================================
// RETRY UTILITY
// ============================================================================

/**
 * Wraps any async function with exponential backoff retry logic.
 * Retries on network errors and 5xx / 429 (rate limit) responses.
 */
async function withRetry<T>(
    fn: () => Promise<T>,
    label: string,
    maxRetries = 3,
    baseDelay = 500
): Promise<T> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await fn();
        } catch (error: unknown) {
            lastError = error;

            const status = (error as { response?: { status?: number } })?.response?.status;
            const isRetryable = !status || status === 429 || status >= 500;

            if (!isRetryable) {
                throw error;
            }

            if (attempt < maxRetries) {
                const delay = baseDelay * Math.pow(2, attempt - 1);
                console.warn(`    [Retry ${attempt}/${maxRetries}] "${label}" failed (${status ?? "network error"}). Retrying in ${delay}ms...`);
                await new Promise(res => setTimeout(res, delay));
            }
        }
    }

    throw lastError;
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/** Formats a date string as "13 Jul 2026" (date only, no time). */
function formatDateOnly(dateString: string | undefined): string {
    if (!dateString) return "N/A";
    const date = new Date(dateString);
    return date.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric"
    });
}

/** Formats a date string as "YYYY-MM-DD" for use in the page title. */
function formatDateYMD(dateString: string | undefined): string {
    if (!dateString) return "0000-00-00";
    const date = new Date(dateString);
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, "0");
    const dd = String(date.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
}

function escapeXml(str: string | undefined | null): string {
    if (!str) return "";
    return str
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&apos;");
}

// ============================================================================
// JIRA JQL & MACRO BUILDERS
// ============================================================================

function buildJqlQuery(
    projectKey: string,
    sprintId: number,
    issueType: string | null = null,
    resolvedKeys: string[] = []
): string {
    if (issueType === ISSUE_TYPES.feature || issueType === ISSUE_TYPES.dependency) {
        if (resolvedKeys.length > 0) {
            return `project="${projectKey}" AND key in (${resolvedKeys.join(",")})`;
        }
        return `project="${projectKey}" AND type = "${issueType}" AND id = "0"`;
    }

    if (issueType === ISSUE_TYPES.defect) {
        if (resolvedKeys.length > 0) {
            return `project="${projectKey}" AND key in (${resolvedKeys.join(",")})`;
        }
        return `project="${projectKey}" AND (type = "${ISSUE_TYPES.bug}" OR type = "${ISSUE_TYPES.defect}") AND id = "0"`;
    }

    return `project="${projectKey}" AND sprint=${sprintId}`;
}

function buildJiraWorkItemsSection(title: string, jqlQuery: string): string {
    const encodedJql = encodeURIComponent(jqlQuery);
    const jiraSearchUrl = `${JIRA_SITE_URL}/issues/?jql=${encodedJql}`;

    return `<h2>${escapeXml(title)}</h2>
<p>
  <a href="${jiraSearchUrl}" data-card-appearance="block">${jiraSearchUrl}</a>
</p>`;
}

function buildReportSections(
    sprintId: number,
    projectKey: string,
    resolvedFeatureKeys: string[] = [],
    resolvedDependencyKeys: string[] = [],
    resolvedDefectKeys: string[] = []
): string {
    let html = "";

    const sections = [
        { title: constants.SECTION_TITLES.allIssues, jql: buildJqlQuery(projectKey, sprintId) },
        { title: constants.SECTION_TITLES.featuresCovered, jql: buildJqlQuery(projectKey, sprintId, ISSUE_TYPES.feature, resolvedFeatureKeys) },
        { title: constants.SECTION_TITLES.dependenciesDelivered, jql: buildJqlQuery(projectKey, sprintId, ISSUE_TYPES.dependency, resolvedDependencyKeys) },
        { title: constants.SECTION_TITLES.defectsCovered, jql: buildJqlQuery(projectKey, sprintId, ISSUE_TYPES.defect, resolvedDefectKeys) }
    ];

    sections.forEach(section => {
        html += buildJiraWorkItemsSection(section.title, section.jql);
        html += "\n\n";
    });

    return html;
}

// ============================================================================
// PAGINATION HELPER
// ============================================================================

/**
 * Fetches ALL issues for a JQL query by looping through pages.
 * Jira caps maxResults at 100 per call — without this, large sprints
 * silently return incomplete data and corrupt your metrics.
 */
async function fetchAllIssues(
    jql: string,
    fields: string[],
    jHeaders: Record<string, string>
): Promise<JiraIssue[]> {
    const allIssues: JiraIssue[] = [];
    let nextPageToken: string | undefined = undefined;
    const pageSize = 100;

    while (true) {
        const body: FetchIssuesBody = {
            jql,
            maxResults: pageSize,
            fields,
            ...(nextPageToken && { nextPageToken })
        };

        const response: AxiosResponse<FetchIssuesResponse> = await withRetry(
            () => axios.post(
                `${JIRA_BASE_URL}/rest/api/3/search/jql`,
                body,
                { headers: jHeaders }
            ),
            `fetchAllIssues (token=${nextPageToken ?? "first page"})`
        );

        const page = response.data;
        const issues = page.issues || [];
        allIssues.push(...issues);

        console.log(`    Fetched ${allIssues.length} issues so far...`);

        nextPageToken = page.nextPageToken;
        if (!nextPageToken || issues.length === 0) break;
    }

    return allIssues;
}

// ============================================================================
// SPRINT WORKLOG HOURS — PER-ISSUE WORKLOG API
// ============================================================================

/**
 * Fetches total time spent (in seconds) across all issues in the sprint,
 * counting ONLY worklog entries whose `started` timestamp falls within
 * the sprint start and end dates.
 */
async function fetchSprintWorklogSeconds(
    issues: JiraIssue[],
    sprintStart: string,
    sprintEnd: string,
    jHeaders: Record<string, string>
): Promise<WorklogResult> {
    const sprintStartDay = new Date(sprintStart);
    sprintStartDay.setUTCHours(0, 0, 0, 0);
    const startedAfterMs = sprintStartDay.getTime();

    const sprintEndDay = new Date(sprintEnd);
    sprintEndDay.setUTCHours(23, 59, 59, 999);
    const startedBeforeMs = sprintEndDay.getTime();

    let totalSeconds = 0;
    const authorHoursMap = new Map<string, number>();

    for (const issue of issues) {
        let startAt = 0;
        const pageSize = 100;

        while (true) {
            const response: AxiosResponse<WorklogResponse> = await withRetry(
                () => axios.get(
                    `${JIRA_BASE_URL}/rest/api/3/issue/${issue.key}/worklog`,
                    {
                        headers: jHeaders,
                        params: {
                            startedAfter: startedAfterMs,
                            startedBefore: startedBeforeMs,
                            startAt,
                            maxResults: pageSize
                        }
                    }
                ),
                `worklogs for ${issue.key} (startAt=${startAt})`
            );

            const data = response.data;
            const worklogs = data.worklogs || [];

            for (const wl of worklogs) {
                const seconds = wl.timeSpentSeconds || 0;
                const authorName = wl.author?.displayName || constants.UNKNOWN_AUTHOR_NAME;

                totalSeconds += seconds;

                const existing = authorHoursMap.get(authorName) || 0;
                authorHoursMap.set(authorName, existing + seconds);
            }

            const fetchedSoFar = startAt + worklogs.length;
            if (fetchedSoFar >= data.total || worklogs.length === 0) break;
            startAt = fetchedSoFar;
        }
    }

    return { totalSeconds, authorHoursMap };
}

// ============================================================================
// COMMITTED STORY POINTS — VELOCITY REPORT API
// ============================================================================

/**
 * Fetches committed story points for a given sprint directly from Jira's
 * internal GreenHopper velocity chart API.
 *
 * This is the same data source Jira's own Velocity Report uses, so it's
 * the most accurate definition of "committed" (i.e. scope at sprint start).
 *
 *     This is an undocumented internal API. Atlassian does not officially
 *     support it and could change or remove it without notice. It works on
 *     both Jira Cloud and Server as of 2025 but treat it as best-effort.
 *
 * @returns committed story points for the given sprintId, or 0 on failure
 */
async function fetchCommittedPointsFromVelocityReport(
    boardId: number,
    sprintId: number,
    jHeaders: Record<string, string>
): Promise<number> {
    const url = `${JIRA_BASE_URL}/rest/greenhopper/1.0/rapid/charts/velocity?rapidViewId=${boardId}`;

    const response: AxiosResponse<VelocityReportResponse> = await withRetry(
        () => axios.get(url, { headers: jHeaders }),
        "GreenHopper velocity report"
    );

    const velocityStats = response.data?.velocityStatEntries;
    if (!velocityStats) {
        throw new Error("Velocity report response missing velocityStatEntries");
    }

    const entry = velocityStats[String(sprintId)];
    if (!entry) {
        throw new Error(`No velocity entry found for sprint ID ${sprintId}`);
    }

    // "estimated" = committed at sprint start, "completed" = delivered
    const committed = entry.estimated?.value ?? 0;
    return committed;
}



// ============================================================================
// ENGINE PIPELINE RUNNER                                                     
// ============================================================================

async function runPipeline(): Promise<void> {
    console.log(` Starting Sprint Report Pipeline [Profile: ${ACTIVE_PROJECT_KEY}]...\n`);

    const jHeaders: Record<string, string> = {
        Authorization: jiraAuth,
        Accept: "application/json",
        "Content-Type": "application/json"
    };

    const cHeaders: Record<string, string> = {
        Authorization: confluenceAuth,
        Accept: "application/json",
        "Content-Type": "application/json"
    };

    // ════════════════════════════════════════════════════════════════
    // STEP 1: Fetch Latest Closed Sprint
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 1: Fetching latest closed sprint from board ${JIRA_BOARD_ID}...`);

    let dynamicSprint: Sprint;
    let sprintId: number;

    try {
        const metaResponse = await withRetry(
            () => axios.get(
                `${JIRA_BASE_URL}/rest/agile/1.0/board/${JIRA_BOARD_ID}/sprint?state=closed&maxResults=0`,
                { headers: jHeaders }
            ),
            "sprint count fetch"
        );

        const totalSprints: number = metaResponse.data?.total;
        if (!totalSprints) throw new Error("No closed sprints found on this board.");

        const finalSprintResponse = await withRetry(
            () => axios.get(
                `${JIRA_BASE_URL}/rest/agile/1.0/board/${JIRA_BOARD_ID}/sprint?state=closed&startAt=${totalSprints - 1}&maxResults=1`,
                { headers: jHeaders }
            ),
            "latest sprint fetch"
        );

        dynamicSprint = finalSprintResponse.data?.values?.[0] as Sprint;
        if (!dynamicSprint?.id || !dynamicSprint?.startDate) {
            throw new Error("Sprint data is missing required fields (id, startDate).");
        }

        sprintId = dynamicSprint.id;
        console.log(`    Sprint Found: ${dynamicSprint.name} (ID: ${sprintId})\n`);

    } catch (error: unknown) {
        const err = error as { response?: { data?: { errorMessages?: string[] } }; message?: string };
        console.error(" Step 1 Failed: Could not fetch sprint data.");
        console.error(" Reason:", err.response?.data?.errorMessages?.join(", ") || err.message);
        process.exit(1);
    }

    console.log(`Sprint endDate raw value: ${dynamicSprint!.endDate}`);

    // ════════════════════════════════════════════════════════════════
    // STEP 2: Fetch Sprint Issues (paginated) & Compute Metrics
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 2: Fetching all sprint issues (paginated) and computing metrics...`);

    let deliveredStoryPoints = 0;
    let dynamicCumulativeHours = 0;
    let resolvedFeatureKeys: string[] = [];
    let resolvedDependencyKeys: string[] = [];
    let resolvedDefectKeys: string[] = [];
    let sprintIssues: JiraIssue[] = [];

    try {
        sprintIssues = await fetchAllIssues(
            `sprint = ${sprintId!}`,
            ["status", STORY_POINTS_FIELD, "issuelinks", "issuetype"],
            jHeaders
        );

        const featureKeysSet = new Set<string>();
        const dependencyKeysSet = new Set<string>();
        const defectKeysSet = new Set<string>();

        sprintIssues.forEach(issue => {
            const points = (issue.fields[STORY_POINTS_FIELD] as number) || 0;
            const issueTypeName = issue.fields.issuetype?.name;
            const status = issue.fields.status?.name?.toLowerCase() || "";

            if (DONE_STATUSES.includes(status)) {
                deliveredStoryPoints += points;
            }

            if (issueTypeName === ISSUE_TYPES.dependency) {
                dependencyKeysSet.add(`"${issue.key}"`);
            }
            if (issueTypeName === ISSUE_TYPES.bug || issueTypeName === ISSUE_TYPES.defect) {
                defectKeysSet.add(`"${issue.key}"`);
            }

            const links = issue.fields.issuelinks || [];
            links.forEach(link => {
                if (link.type?.name !== LINK_TYPE_PARENT) return;

                const linkedIssue = link.inwardIssue;
                if (!linkedIssue) return;

                const linkedType = linkedIssue.fields?.issuetype?.name;

                if (linkedType === ISSUE_TYPES.feature) featureKeysSet.add(`"${linkedIssue.key}"`);
                if (linkedType === ISSUE_TYPES.dependency) dependencyKeysSet.add(`"${linkedIssue.key}"`);
                if (linkedType === ISSUE_TYPES.bug || linkedType === ISSUE_TYPES.defect) defectKeysSet.add(`"${linkedIssue.key}"`);
            });
        });

        resolvedFeatureKeys = Array.from(featureKeysSet);
        resolvedDependencyKeys = Array.from(dependencyKeysSet);
        resolvedDefectKeys = Array.from(defectKeysSet);

        console.log(`    Total Issues in Sprint:      ${sprintIssues.length}`);
        console.log(`    Delivered Story Points:      ${deliveredStoryPoints}`);
        console.log(`    Unique Linked Features:      ${resolvedFeatureKeys.length}`);
        console.log(`    Dependency keys found: ${resolvedDependencyKeys.join(", ")}`);
        console.log(`    Unique Linked Dependencies:  ${resolvedDependencyKeys.length}`);
        console.log(`    Unique Linked Defects:       ${resolvedDefectKeys.length}\n`);

    } catch (error: unknown) {
        const err = error as { response?: { data?: { errorMessages?: string[] } }; message?: string };
        console.error(" Step 2 Failed: Could not fetch or process sprint issues.");
        console.error(" Reason:", err.response?.data?.errorMessages?.join(", ") || err.message);
        process.exit(1);
    }

    // ════════════════════════════════════════════════════════════════
    // STEP 2.5: Fetch Worklog Hours Logged During Sprint Window
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 2.5: Fetching worklogs logged during sprint window...`);
    console.log(`    Sprint window: ${dynamicSprint!.startDate} → ${dynamicSprint!.endDate}`);

    let authorHoursMap = new Map<string, number>();

    try {
        const { totalSeconds: totalWorklogSeconds, authorHoursMap: worklogAuthorMap } =
            await fetchSprintWorklogSeconds(
                sprintIssues,
                dynamicSprint!.startDate,
                dynamicSprint!.endDate,
                jHeaders
            );

        authorHoursMap = worklogAuthorMap;
        dynamicCumulativeHours = Math.round(totalWorklogSeconds / 3600);
        console.log(`    Cumulative Time Logged (sprint window only): ${dynamicCumulativeHours} hours`);

        authorHoursMap.forEach((seconds, name) => {
            console.log(`    ${name}: ${Math.round(seconds / 3600 * 10) / 10}h`);
        });
        console.log();

    } catch (error: unknown) {
        const err = error as { response?: { data?: { errorMessages?: string[] } }; message?: string };
        console.warn(" Step 2.5 Warning: Could not fetch worklog data.");
        console.warn(" Reason:", err.response?.data?.errorMessages?.join(", ") || err.message);
        console.warn(" Falling back to 0 — update the draft manually if needed.\n");
        dynamicCumulativeHours = 0;
    }

    // ════════════════════════════════════════════════════════════════
    // STEP 3: Fetch Committed Story Points via Velocity Report
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 3: Fetching committed story points from GreenHopper velocity report...`);

    let committedStoryPoints = 0;

    try {
        committedStoryPoints = await fetchCommittedPointsFromVelocityReport(JIRA_BOARD_ID, sprintId!, jHeaders);
        console.log(`    Committed Story Points (at sprint start): ${committedStoryPoints}\n`);

    } catch (error: unknown) {
        const err = error as { response?: { data?: { message?: string } }; message?: string };
        console.warn(" Step 3 Warning: Could not fetch committed points from velocity report.");
        console.warn(" Reason:", err.response?.data?.message || err.message);
        console.warn(" Falling back to 0 — update the draft manually if needed.\n");
        committedStoryPoints = 0;
    }

    // ════════════════════════════════════════════════════════════════
    // STEP 4: Build Page Content
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 4: Building Confluence page content...`);

    let storageContent: string;

    try {
        storageContent = buildPageContent({
            dynamicSprint: dynamicSprint!,
            authorHoursMap,
            jiraIssuesUrl: `${JIRA_SITE_URL}/issues/?jql=${encodeURIComponent(buildJqlQuery(targetConfig.jiraProjectKey, sprintId!))}`,
            burndownUrl: `${JIRA_SITE_URL}/jira/software/c/projects/${targetConfig.jiraProjectKey}/boards/${JIRA_BOARD_ID}/reports/sprint-retrospective?sprint=${sprintId}`,
            velocityUrl: `${JIRA_SITE_URL}/jira/software/projects/${targetConfig.jiraProjectKey}/boards/${JIRA_BOARD_ID}/reports/velocity`,
            committedStoryPoints,
            deliveredStoryPoints,
            dynamicCumulativeHours,
            sprintId: sprintId!,
            jiraProjectKey: targetConfig.jiraProjectKey,
            resolvedFeatureKeys,
            resolvedDependencyKeys,
            resolvedDefectKeys,
            teamSize: TEAM_SIZE_DEFAULT,
            initialNoteText: INITIAL_NOTE_TEXT,
            jiraSiteUrl: JIRA_SITE_URL!,
        });

    } catch (error: unknown) {
        const err = error as { message?: string };
        console.error(" Step 4 Failed: Could not build page content.");
        console.error(" Reason:", err.message);
        process.exit(1);
    }

    // ════════════════════════════════════════════════════════════════
    // STEP 5: Publish Draft to Confluence
    // ════════════════════════════════════════════════════════════════
    console.log(` Step 5: Publishing draft to Confluence...`);

    try {
        const sprintEndDateYMD = formatDateYMD(dynamicSprint!.endDate);
        const pageTitle = constants.PAGE_TITLE_TEMPLATE
            .replace("{PROJECT_KEY}", ACTIVE_PROJECT_KEY)
            .replace("{DATE}", sprintEndDateYMD);

        const payload = {
            type: constants.CONFLUENCE_PAGE_TYPE,
            title: pageTitle,
            space: { key: targetConfig.spaceKey },
            status: constants.CONFLUENCE_PAGE_STATUS,
            ancestors: [{ id: targetConfig.parentPageId }],
            body: {
                storage: {
                    value: storageContent!,
                    representation: constants.CONFLUENCE_STORAGE_REPRESENTATION
                }
            }
        };

        const result = await withRetry(
            () => axios.post(`${CONFLUENCE_BASE_URL}${constants.CONFLUENCE_API_CONTENT_PATH}`, payload, { headers: cHeaders }),
            "Confluence page creation"
        );

        const editPath: string | undefined = result.data?._links?.edit || result.data?._links?.webui;
        const viewLink = editPath
            ? `${CONFLUENCE_BASE_URL}${editPath}`
            : `${CONFLUENCE_BASE_URL}${constants.CONFLUENCE_VIEWPAGE_PATH}${result.data.id}`;

        const separator = "=".repeat(constants.LOG_SEPARATOR_LENGTH);
        console.log("\n" + separator);
        console.log(`    ${constants.LOG_MESSAGES.successDraftPublished}`);
        console.log(separator);
        console.log(` ${constants.LOG_MESSAGES.pageTitle}        ${pageTitle}`);
        console.log(` ${constants.LOG_MESSAGES.contentId}        ${result.data.id}`);
        console.log(` ${constants.LOG_MESSAGES.editorDraftLink}: ${viewLink}`);

    } catch (error: unknown) {
    const err = error as { response?: { data?: { message?: string; errorMessages?: string[] } }; message?: string };
    console.error(constants.ERROR_MESSAGES.step5Failed);
    console.error(constants.ERROR_MESSAGES.step5Reason, err.response?.data?.message || err.response?.data?.errorMessages?.join(", ") || err.message);
    process.exit(1);
}
}

runPipeline();