# Code signing the installer

Unsigned installers trigger the Windows SmartScreen warning ("Windows protected your PC").
The release workflow signs the installer automatically as soon as signing credentials are configured.
Without them it keeps building unsigned installers, so nothing breaks in the meantime.

## Option A – Azure Trusted Signing (wired into the workflow)
About USD 10 per month; identity validation for an individual or an organization takes a few days.

1. In the Azure portal create a **Trusted Signing account** and, after identity validation, a
   **certificate profile** (type *Public Trust*).
2. Create an **app registration** (Microsoft Entra ID) with a client secret and give it the role
   **Trusted Signing Certificate Profile Signer** on the signing account.
3. In GitHub → repository **Settings → Secrets and variables → Actions** add:

   | type | name | value |
   |---|---|---|
   | secret | `AZURE_TENANT_ID` | Directory (tenant) ID of the app registration |
   | secret | `AZURE_CLIENT_ID` | Application (client) ID |
   | secret | `AZURE_CLIENT_SECRET` | client secret value |
   | variable | `AZURE_SIGN_ENDPOINT` | account endpoint, e.g. `https://weu.codesigning.azure.net/` |
   | variable | `AZURE_SIGN_ACCOUNT` | Trusted Signing account name |
   | variable | `AZURE_SIGN_PROFILE` | certificate profile name |
   | variable | `AZURE_SIGN_PUBLISHER` | publisher name exactly as in the certificate (the validated name) |

4. Push to `main` (or run the workflow manually). The log of the *Build installer* step says
   "Signing with Azure Trusted Signing".

## Option B – SignPath Foundation (free for open source)
SignPath signs open-source projects for free after an application at <https://signpath.org>.
They provide a GitHub Action that submits the built installer for signing; once the project is approved,
replace the *Build installer* signing part of `.github/workflows/release.yml` with their action
(see SignPath's documentation for the `signpath/github-action-submit-signing-request` action).

## Note on updates
Once releases are signed, keep signing every release: electron-updater checks that an update is signed by the
same publisher as the installed version.
