# The user's laptop (bridge)

This machine is a server. The user's laptop is reachable through `0to1 bridge`. Check first: `0to1 bridge status`.
If the laptop is offline, say so and continue with the work that does not need it. Do not say "I cannot reach the laptop" before you try.

## Handoff files reach the laptop by themselves

- Write handoffs with `0to1 handoff new`. A background sync copies open handoffs to the laptop folder and brings back the ones the user finished.
- To finish a handoff on the laptop, the user moves the file into the `done` folder there, or deletes it.
- Force a sync now: `0to1 bridge sync`. If the laptop is offline, nothing happens; the next sync catches up.
- Never put a secret value in a handoff. Write the command that sets the secret.

## Browser: pick the first row that fits

| Need | Use |
|---|---|
| A public page: read, screenshot, test a deployed URL | The headless browser on this machine. It is the fastest |
| The site blocks server addresses or bot checks, or the user must watch, log in or solve a CAPTCHA | The laptop browser: `0to1 bridge browser open` |
| The user's own logged-in browser profile | Ask the user first. Do not start or stop their browser yourself |

## Rules for the laptop browser

1. `0to1 bridge browser open` prints a CDP address on `127.0.0.1`. Connect to it from this machine (for example Playwright `connectOverCDP`).
2. **Always close it:** run `0to1 bridge browser close` when the work is done, also when the work failed. An open CDP port gives full control of that browser profile.
3. **Never expose CDP beyond `127.0.0.1`.** Do not bind it to another address. Do not forward the port to another host. Do not change the tunnel flags.
4. Do not stop a browser that this tool did not start. If the port is in use, tell the user.
5. Do not install or update browsers on the laptop without asking. Give the user the command in a handoff.
6. No payments, sends or posts in the laptop browser unless the user is watching and said yes.
7. In your final report, say that you opened the laptop browser and that you closed it.
