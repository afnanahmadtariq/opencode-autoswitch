# opencode-autoswitch

An OpenCode V2 plugin that switches between saved ChatGPT accounts in order when OpenCode reports that the active account has reached its ChatGPT usage limit. It asks OpenCode to retry the failed step in the same chat.

## Install in OpenCode

1. In OpenCode, use `/connect` → **OpenAI** → **Sign in with ChatGPT** to save at least two accounts. Activate the account you want to start with.
2. Add this entry to the `plugins` array in your OpenCode config (`%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows for all projects, or `opencode.jsonc` in a specific project). Keep any existing entries.

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
        "github:afnanahmadtariq/opencode-autoswitch#semver:*",
     ],
   }
   ```

   This selects the latest stable tag. To pin a version, replace `#semver:*` with a tag from [GitHub Releases](https://github.com/afnanahmadtariq/opencode-autoswitch/releases).
3. If needed, run `/reload` to load the plugin. This plugin uses the OpenCode V2 retry and model-resolution hooks, available in V2.5.1 and V2.6.4.

### How fallback works

- By default, the plugin detects saved OpenAI OAuth accounts and tries them in sequence, starting from the active account. It skips accounts that need sign-in or are still cooling down. It can wrap to an earlier account once that account's cooldown ends. Cooldown uses the provider's reported retry delay, or one hour if none is reported.
- Switching and retrying happen within the same chat without `/reload`. If every account is unavailable, the plugin stops rather than waiting or checking repeatedly. Once an account is available, retry in the chat. OpenCode's built-in retry limit still applies.
- To use a fixed order, replace the string in `plugins` with an object containing the same `package` and `"options": { "accounts": ["primary", "backup"] }`. Use labels or credential IDs from `opencode auth list`. Fixed order starts at the active account and stops at the end without wrapping.
- A switch applies across the same OpenCode server. OpenCode retries the failed step in the same session. An active `/goal` keeps running if the retry succeeds. If OpenCode instead pauses that goal because of the same step failure after a successful account switch, the plugin resumes it once. It leaves manually paused goals, ordinary rate limits, workspace-admin caps, and requests outside the session retry hook alone.

## Development

To load a local checkout next to your OpenCode config, use `"package": "./opencode-autoswitch"`.

Use the Node.js version in `.nvmrc` and the npm version in `package.json`. Run `npm ci`, `npm run check`, and `npm test`.

## Contributing

Create a branch from `main`, make focused changes, and run `npm run check` and `npm test` before opening a pull request. For bug reports, include your OpenCode version and whether you used automatic detection or a fixed order. Remove account IDs and tokens from any logs you share.

## Release

Run `npm run version:bump -- patch` (or use `minor` or `major`). This updates `package.json` and `package-lock.json` without creating a local tag. Commit both files together. When the version reaches `main`, the workflow runs the checks, creates the matching `v` tag and GitHub release, and attaches the npm tarball. Already released versions are skipped. No npm registry credentials are needed.

Use `npm run version:bump -- prepatch --preid=rc` to start a release candidate and `npm run version:bump -- prerelease --preid=rc` for the next one. Prereleases never receive GitHub's **Latest** badge; it goes to the highest stable release.

## License

[GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`).
