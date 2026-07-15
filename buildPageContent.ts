import constants from "./constants.json";

const { TABLE_HEADERS, SECTION_TITLES, FALLBACKS, COL_WIDTHS, SPRINT_GOAL_STATUS, OVERALL_STATUS, TEAM_NAME } = constants;

export interface PageContentParams {
    dynamicSprint: { goal?: string; startDate: string; endDate: string };
    authorHoursMap: Map<string, number>;
    jiraIssuesUrl: string;
    burndownUrl: string;
    velocityUrl: string;
    committedStoryPoints: number;
    deliveredStoryPoints: number;
    dynamicCumulativeHours: number;
    sprintId: number;
    jiraProjectKey: string;
    resolvedFeatureKeys: string[];
    resolvedDependencyKeys: string[];
    resolvedDefectKeys: string[];
    teamSize: number;
    initialNoteText: string;
    jiraSiteUrl: string;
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

function formatDateOnly(dateString: string | undefined): string {
    if (!dateString) return "N/A";
    return new Date(dateString).toLocaleDateString("en-GB", {
        day: "numeric", month: "short", year: "numeric"
    });
}

function buildStatusMacro(colour: string, title: string): string {
    return `<ac:structured-macro ac:name="status" ac:schema-version="1"><ac:parameter ac:name="colour">${colour}</ac:parameter><ac:parameter ac:name="title">${title}</ac:parameter></ac:structured-macro>`;
}

function buildJqlQuery(projectKey: string, sprintId: number, issueType: string | null = null, resolvedKeys: string[] = []): string {
    if (issueType === constants.ISSUE_TYPES.feature || issueType === constants.ISSUE_TYPES.dependency) {
        return resolvedKeys.length > 0
            ? `project="${projectKey}" AND key in (${resolvedKeys.join(",")})`
            : `project="${projectKey}" AND type = "${issueType}" AND id = "0"`;
    }
    if (issueType === constants.ISSUE_TYPES.defect) {
        return resolvedKeys.length > 0
            ? `project="${projectKey}" AND key in (${resolvedKeys.join(",")})`
            : `project="${projectKey}" AND (type = "Bug" OR type = "Defect") AND id = "0"`;
    }
    return `project="${projectKey}" AND sprint=${sprintId}`;
}

function buildGoalsHtml(goal?: string): string {
    if (!goal?.trim()) return FALLBACKS.noGoal;
    return goal
        .split("\n")
        .filter(g => g.trim())
        .map(g => `<li>${escapeXml(g.trim().replace(/^-\s*/, ""))}</li>`)
        .join("");
}

function buildAuthorTableHtml(authorHoursMap: Map<string, number>): string {
    const rows = [...authorHoursMap.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name, seconds]) => {
            const hours = Math.round((seconds / 3600) * 10) / 10;
            return `
    <tr>
      <td>${escapeXml(name)}</td>
      <td>${hours}${FALLBACKS.hoursUnit}</td>
    </tr>`;
        })
        .join("");

    return `
<h2>${SECTION_TITLES.hoursLoggedByTeamMember}</h2>
<table>
  <colgroup>
    <col style="width: ${COL_WIDTHS.half};" />
    <col style="width: ${COL_WIDTHS.half};" />
  </colgroup>
  <tbody>
    <tr>
      <th><strong>${TABLE_HEADERS.teamMember}</strong></th>
      <th><strong>${TABLE_HEADERS.hoursLogged}</strong></th>
    </tr>
    ${rows}
  </tbody>
</table>`;
}

function buildReportSections(sprintId: number, projectKey: string, resolvedFeatureKeys: string[], resolvedDependencyKeys: string[], resolvedDefectKeys: string[], jiraSiteUrl: string): string {
    const sections = [
        { title: SECTION_TITLES.allIssues, jql: buildJqlQuery(projectKey, sprintId) },
        { title: SECTION_TITLES.featuresCovered, jql: buildJqlQuery(projectKey, sprintId, constants.ISSUE_TYPES.feature, resolvedFeatureKeys) },
        { title: SECTION_TITLES.dependenciesDelivered, jql: buildJqlQuery(projectKey, sprintId, constants.ISSUE_TYPES.dependency, resolvedDependencyKeys) },
        { title: SECTION_TITLES.defectsCovered, jql: buildJqlQuery(projectKey, sprintId, constants.ISSUE_TYPES.defect, resolvedDefectKeys) },
    ];

    return sections.map(({ title, jql }) => {
        const url = `${jiraSiteUrl}/issues/?jql=${encodeURIComponent(jql)}`;
        return `<h2>${escapeXml(title)}</h2>\n<p>\n  <a href="${url}" data-card-appearance="block">${url}</a>\n</p>`;
    }).join("\n\n");
}

export function buildPageContent(params: PageContentParams): string {
    const {
        dynamicSprint, authorHoursMap, jiraIssuesUrl, burndownUrl, velocityUrl,
        committedStoryPoints, deliveredStoryPoints, dynamicCumulativeHours,
        sprintId, jiraProjectKey, resolvedFeatureKeys, resolvedDependencyKeys,
        resolvedDefectKeys, teamSize, initialNoteText, jiraSiteUrl
    } = params;

    const goalsHtml = buildGoalsHtml(dynamicSprint.goal);
    const authorTableHtml = buildAuthorTableHtml(authorHoursMap);
    const reportSections = buildReportSections(sprintId, jiraProjectKey, resolvedFeatureKeys, resolvedDependencyKeys, resolvedDefectKeys, jiraSiteUrl);

    return `
<table>
  <colgroup>
    <col style="width: ${COL_WIDTHS.quarter};" />
    <col style="width: ${COL_WIDTHS.threeQuarter};" />
  </colgroup>
  <tbody>
    <tr>
      <th><strong>${TABLE_HEADERS.sprintStartDate}</strong></th>
      <td>${formatDateOnly(dynamicSprint.startDate)}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.sprintEndDate}</strong></th>
      <td>${formatDateOnly(dynamicSprint.endDate)}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.teamName}</strong></th>
      <td>${TEAM_NAME}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.issues}</strong></th>
      <td><a href="${jiraIssuesUrl}" data-card-appearance="inline">${jiraIssuesUrl}</a></td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.sprintGoal}</strong></th>
      <td>
        <p>${buildStatusMacro(SPRINT_GOAL_STATUS.colour, SPRINT_GOAL_STATUS.title)}</p>
        <ul>${goalsHtml}</ul>
      </td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.status}</strong></th>
      <td>${buildStatusMacro(OVERALL_STATUS.colour, OVERALL_STATUS.title)}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.teamSize}</strong></th>
      <td>${teamSize}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.committedStoryPoints}</strong></th>
      <td>${committedStoryPoints}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.deliveredStoryPoints}</strong></th>
      <td>${deliveredStoryPoints}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.cumulativeTimeSpent}</strong></th>
      <td>${dynamicCumulativeHours} ${FALLBACKS.hoursLabel}</td>
    </tr>
    <tr>
      <th><strong>${TABLE_HEADERS.note}</strong></th>
      <td>${initialNoteText}</td>
    </tr>
  </tbody>
</table>

<hr />
${authorTableHtml}
${reportSections}

<hr />

<h2>${SECTION_TITLES.sprintRetrospective}</h2>
<p>
  <a href="${burndownUrl}" data-card-appearance="block">${burndownUrl}</a>
</p>

<h2>${SECTION_TITLES.velocityChart}</h2>
<p>
  <a href="${velocityUrl}" data-card-appearance="block">${velocityUrl}</a>
</p>
`;
}