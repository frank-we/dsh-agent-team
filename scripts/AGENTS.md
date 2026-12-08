# Scripts Guidance

## Browser acceptance

`npm run test:browser` uses `CHROME_PATH` when the default `/usr/bin/google-chrome` is unavailable. On this macOS host, Microsoft Edge is an acceptable Chromium-based fallback:

```bash
CHROME_PATH='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' npm run test:browser
```

For a narrow journey, keep the same override and pass the existing test filter:

```bash
CHROME_PATH='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' npm run test:browser -- -t 'journey name'
```

Do not modify `scripts/run-browser-test.mjs` or add a second browser runner for this fallback. Record the exact `CHROME_PATH`, test filter, exit code, and first product assertion failure when reporting browser results. If neither the default path nor the explicit fallback exists, classify the result as an environment/setup failure rather than a product failure.
