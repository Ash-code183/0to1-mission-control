# Handoffs

- The human must log in, run sudo, pass a CAPTCHA or 2FA, paste text into a form, approve a
  payment, or copy more than 3 lines? Write a handoff:
  `0to1 handoff new "<topic>" --what "…" --why "…" --step "…" [--laptop|--server|--browser "…"]`.
  The `handoff` skill has the full format.
- Do all the work you can do yourself first. Then write the handoff.
- Never put a secret value in a handoff, a chat message, a file, or a commit. Write the command
  that stores it: `0to1 secret set NAME <scope>`.
- Report only the file name: `waiting on you: <file>`. Put that line in your final report too.
- The same topic on the same day updates the same file. Do not make `-v2` copies.
- Do not delete handoff files. The human marks them done.
