---
description: Generate TypeScript types for the Separe schema and every defineQuery() result, and wire them into the build.
---

# Separe typegen

1. **Source.** Typegen reads the schema deployed on the server: the `api` block of `separe.config.ts`, or `--url` and `--project` (signed in with `npx separe login`, or `SEPARE_READ_TOKEN` / `SEPARE_TOKEN`). Deploy the schema first when the code changed. Only where `@separecms/server` is installed does it read the local `separe.config.ts`.
2. **Run.**

   ```bash
   npx separe typegen --out separe.types.ts --queries "src/**/*.{ts,tsx}"
   ```

   Quote the glob so the shell does not expand it. `--queries` adds a result type for every `defineQuery()`.
3. **Use the types.** Import the generated document types and query result types instead of writing them by hand; type the client calls with the query result types.
4. **Keep them current.** Add a script (`"typegen": "separe typegen --out separe.types.ts --queries 'src/**/*.ts'"`) and run it after every schema change (`/separe-deploy-schema`) and in CI before the type check.
5. **Check.** Run the project's type check; fix code the new types reveal instead of loosening them.
