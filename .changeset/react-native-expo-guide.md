---
"workers-sentinel": minor
---

New "React Native / Expo" guide (project platform `react-native`): the Expo package `@didisouzacosta/sentinel-expo` (config plugin with the DSN and project slug, `Sentinel.start()`, consent) and `npx sentinel-expo upload-sourcemaps` for Hermes source maps, plus the bare React Native setup with `@didisouzacosta/sentinel/react-native`. Projects stored as `react-native…` or `expo` now open it instead of the "No SDK" guide. A contract test ingests a Sentinel JS 0.4.0 fatal Hermes error and maps it with a composed map uploaded under `main.jsbundle`. The Sentinel JS contract fixtures are updated to 0.4.0 (version only).
