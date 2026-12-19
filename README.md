# opencode-autoswitch

An OpenCode V2 plugin that switches between saved ChatGPT accounts in order when OpenCode reports that the active account has reached its ChatGPT usage limit. It asks OpenCode to retry the failed step in the same chat.

## Install in OpenCode

1. In OpenCode, use `/connect` → **OpenAI** → **Sign in with ChatGPT** to save each account. Give each one a unique label, such as `primary` and `backup`. Activate the account you want to start with.
2. Add this entry to the `plugins` array in your OpenCode config (`%USERPROFILE%\.config\opencode\opencode.jsonc` on Windows for all projects, or `opencode.jsonc` in a specific project). Keep any existing entries.

   ```jsonc
   {
     "$schema": "https://opencode.ai/config.json",
     "plugins": [
       {
         "package": "github:afnanahmadtariq/opencode-autoswitch#v0.1.0",
         "options": {
           "accounts": ["primary", "backup"],
         },
       },
     ],
   }
   ```

   Use a version from [GitHub Releases](https://github.com/afnanahmadtariq/opencode-autoswitch/releases). OpenCode installs the plugin from the tag. List your saved account labels in priority order, or use their credential IDs from `opencode auth list`.
3. If needed, run `/reload` to load the plugin. This plugin uses the OpenCode V2 retry and model-resolution hooks, available in V2.5.1 and V2.6.4.

The plugin starts from whichever listed account is active. It stops at the last account and does not switch back when a quota resets; you can reactivate `primary` in `/connect`. A switch changes the active OpenAI account for all sessions on the same OpenCode server. The plugin handles the `provider.chatgpt-limit` error in the session retry hook. Ordinary rate limits, workspace-admin caps, and failures outside that hook are unaffected.

## Development

To load a local checkout, use its directory as `package`, for example `file:///C:/Users/afnan/Documents/GitHub/opencode-autoswitch`.

Use the Node.js version in `.nvmrc` and the npm version in `package.json`. Run `npm ci`, `npm run check`, and `npm test`.

## Release

Run `npm run version:bump -- patch` (or use `minor` or `major`). This updates `package.json` and `package-lock.json` without creating a local tag. Commit both files together. When the version reaches `main`, the workflow runs the checks, creates the matching `v` tag and GitHub release, and attaches the npm tarball. Already released versions are skipped. No npm registry credentials are needed.
