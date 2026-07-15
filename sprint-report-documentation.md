# Sprint Report Automation Documentation

## Problem statement

The team needed a repeatable way to create a sprint report for Confluence after each closed sprint. The workflow had to pull current sprint information from Jira, calculate sprint metrics, and publish a draft page that could be reviewed before publication.

The implementation in this folder is built around that need and uses the actual project files present in the repository.

## Solution found

A Node.js + TypeScript pipeline was added to automate the sprint reporting flow:

- It connects to Jira to find the latest closed sprint and fetch sprint issues.
- It calculates sprint-level metrics such as delivered story points and worklog hours.
- It uses the Jira GreenHopper velocity API to retrieve committed story points.
- It builds Confluence storage-format page content and publishes it as a draft page.

The workflow is implemented in [file.ts](file.ts), the Confluence page body is assembled in [buildPageContent.ts](buildPageContent.ts), and the project configuration lives in [constants.json](constants.json).

## Implementation details

### 1. Pipeline flow

The main script in [file.ts](file.ts) runs the following steps:

1. Fetch the latest closed sprint from the configured Jira board.
2. Fetch sprint issues and compute delivered story points and linked feature/dependency/defect keys.
3. Fetch worklog entries for the sprint window and aggregate hours by team member.
4. Fetch committed story points from the Jira velocity report.
5. Build the Confluence page body.
6. Publish the draft page to Confluence.

### 2. Key files

- [file.ts](file.ts)
  - Main orchestration logic.
  - Handles Jira and Confluence authentication.
  - Implements retry logic for API calls.
  - Publishes the Confluence draft page.

- [buildPageContent.ts](buildPageContent.ts)
  - Builds the HTML/Confluence storage representation for the report body.
  - Includes sprint summary rows, team-member hours table, Jira issue links, and burndown/velocity links.

- [constants.json](constants.json)
  - Contains project-specific values such as:
    - Active project key: NFRONT
    - Jira board ID: 1517
    - Team size default: 6
    - Parent Confluence page ID: 2449473932
    - Page title template: Sprint {PROJECT_KEY}-{DATE} Report

- [package.json](package.json)
  - Defines the runtime dependencies and the start script.
  - The script uses `tsx` to run the TypeScript entry point.

- [.env](.env)
  - Stores local environment values such as Jira and Confluence base URLs, emails, API tokens, and site URL.

- [.github/workflows/sprint-report.yml](.github/workflows/sprint-report.yml)
  - Runs the pipeline from GitHub Actions.
  - Executes on a schedule and also supports manual dispatch.

### 3. Current automation behavior

The current workflow is configured to:

- run on a schedule with a cron expression of `0 9 * * 1`
- run on manual dispatch via GitHub Actions
- skip or run based on the ISO week parity check in the workflow

## Set up guide

### Prerequisites

- Node.js 20 or newer
- npm
- Access to the Jira instance used by the script
- Access to the Confluence space and parent page used by the script

### 1. Install dependencies

From this folder, run:

```bash
npm install
```

### 2. Configure environment variables

The project expects the following environment values to be available locally in [.env](.env):

- `JIRA_BASE_URL`
- `JIRA_EMAIL`
- `JIRA_API_TOKEN`
- `JIRA_SITE_URL`
- `JIRA_BOARD_ID`
- `CONFLUENCE_BASE_URL`
- `CONFLUENCE_EMAIL`
- `CONFLUENCE_API_TOKEN`
- `CONFLUENCE_SPACE_KEY`

The current repository already contains a local environment file at [.env](.env), and it should be updated with the correct values for the target Jira and Confluence environments.

### 3. Run locally

Run the script with:

```bash
npm run start
```

Or directly with:

```bash
npx tsx file.ts
```

### 4. Configure GitHub Actions

The workflow in [.github/workflows/sprint-report.yml](.github/workflows/sprint-report.yml) expects these values to be provided as GitHub repository secrets:

- `JIRA_BASE_URL`
- `JIRA_EMAIL`
- `JIRA_API_TOKEN`
- `JIRA_SITE_URL`
- `JIRA_BOARD_ID`
- `CONFLUENCE_BASE_URL`
- `CONFLUENCE_EMAIL`
- `CONFLUENCE_API_TOKEN`
- `CONFLUENCE_SPACE_KEY`

Once those secrets are configured, the workflow can run automatically or from the Actions tab.

### 5. Expected output

When the pipeline runs successfully, it creates a Confluence draft page with:

- sprint summary information
- sprint goal and status
- story point totals
- cumulative worklog hours
- links to Jira issue searches for all issues, features, dependencies, and defects
- links to sprint retrospective and velocity views
