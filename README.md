# ephios-forms

A standalone [ephios](https://ephios.de/) plugin providing a Formbricks-backed form builder, member response management, private file attachments, PDF/CSV export, edit history logging, and ephios approval workflows (including working-hours grants).

## Features

- **In-app Form Builder**: Create and edit multi-section forms with conditional routing, validation rules, quizzes with answer keys and scoring, linear scales, ratings, grids, dates, working-hours spans, and file uploads.
- **Role-Based Permissions**: Adds two ephios group permissions — **Submit forms** (`forms_plugin.submit_forms`) and **Manage forms** (`forms_plugin.manage_forms`) — while reusing ephios' built-in working-hours group authority (`core.decide_workinghours_for_group`) for hour approvals.
- **Privacy & Ownership**: Supports anonymous member submissions with HMAC-signed survey-scoped ownership tokens for private response listing, editing, and single-response limits, as well as optional public Formbricks links for non-quiz forms.
- **Approval Workflows & Notifications**: Integrates with ephios `Consequence` approvals and `Notification` delivery; auto-approves working hours when the submitter is authorized to decide their own hours.
- **PDF Export & Edit History**: Exports individual or full-form responses to PDF and records structured form changes, archiving, restoring, and deletions in ephios' built-in edit history (`modellogging`).

## Compatibility

- Tested against pure stock `ephios>=0.27` (`ephios==0.27.1`) with no core modifications required.
- Python `>=3.11`
- Self-hosted Formbricks instance supporting v3 survey `singleUse` updates, question deletion without changing surviving IDs, and batch response deletion IDs.

## Installation

Install the package into your ephios Python environment:

```bash
pip install ephios-forms
```

Run database migrations:

```bash
python -m ephios migrate
```

Then enable **Forms** in ephios under **Settings → General** (`general__enabled_plugins`), configure Formbricks (via **Settings → External services** when `ephios-services` is enabled, or **Settings → Forms** when running standalone), and grant **Submit forms** / **Manage forms** to the appropriate groups.

## Configuration

No changes to `ephios.settings` or custom environment variables are required.

- When the standalone `ephios-services` plugin is installed and enabled, configure Formbricks under **Settings → External services** (`ephios-forms` reads `FORMBRICKS_URL`, `FORMBRICKS_API_KEY`, `FORMBRICKS_WORKSPACE_ID`, and `FORMBRICKS_PUBLIC_URL` via stock `provide_dynamic_settings` and hides its duplicate **Settings → Forms** section).
- When running `ephios-forms` standalone without `ephios-services`, configure Formbricks under **Settings → Forms** (all values start strictly blank):

| Preference | Default | Description |
| --- | --- | --- |
| `forms__formbricks_url` | `""` | Base URL for the Formbricks management/client API. |
| `forms__formbricks_api_key` | `""` | Formbricks API key with manage access to the configured workspace. When empty, forms links are hidden from navigation menus. |
| `forms__formbricks_workspace_id` | `""` | Formbricks workspace ID scoping all surveys, responses, and private storage paths. |
| `forms__formbricks_public_url` | `""` | Optional public base URL matching Formbricks' `PUBLIC_URL` (used for public non-quiz form links and client API `Host` routing). Leave empty to disable public links. |

## Development & Testing

```bash
pytest
```

The test suite mocks Formbricks HTTP calls and runs against pure stock `ephios.settings` with an isolated SQLite database.

## License

MIT License — see [LICENSE](LICENSE).
