import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");

assert.match(
  page,
  /const \[currentLanguage, setCurrentLanguage\] = useState<LanguageCode>\("hi"\);/,
  "Server and browser first render must start with Hindi, without reading localStorage during initialization."
);

const initialLoadStart = page.indexOf("// 1. Initial Load, Native Online/Offline Detection & Auto-Sync");
const initialLoadEnd = page.indexOf("}, []);", initialLoadStart);
assert.ok(initialLoadStart >= 0 && initialLoadEnd > initialLoadStart, "Expected the one-time initial-load effect.");
const initialLoadEffect = page.slice(initialLoadStart, initialLoadEnd);
assert.match(
  initialLoadEffect,
  /const savedLang = getStoredLanguage\(\);\s*setCurrentLanguage\(savedLang\);/,
  "Saved language preference must be restored after hydration."
);

assert.match(page, /setStoredLanguage\(lang\);/, "Language selection must continue persisting the user's choice.");

console.log("PASS: language starts consistently for hydration, then restores and persists the saved preference.");
