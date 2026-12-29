# Package Management

This project uses pnpm exclusively.

- NEVER use `npm`.
- NEVER use `npx`.
- Use `pnpm install` instead of `npm install`.
- Use `pnpm add` instead of `npm install <package>`.
- Use `pnpm run <script>` or `pnpm <script>` instead of `npm run <script>`.
- Use `pnpm dlx` instead of `npx`.
- Do not create or modify `package-lock.json`.
- `pnpm-lock.yaml` is the canonical lockfile.

# Frontend

- Read `docs/DESIGN.md` before designing or changing product UI.
- Refer to `docs/UI-PLAN.md` as well for the direction for the app UI
- Reuse existing frontend components when available.
- `docs/DESIGN.md` is the product-design authority.
- Check `frontend/src/design/README.md` and the Storybook catalog before adding a shared control.
- Import reusable UI from `frontend/src/design`. Keep service calls, account permissions and feature state with the feature.
- Use semantic color roles and shared type, spacing, surface and motion tokens. Keep the mobile overrides out of public web.
- Add a story for each new shared component. Cover meaningful states, accessible names, keyboard focus, 320px layouts and reduced motion.
- Run `pnpm test:design` for shared visual changes. Review screenshot differences before updating baselines.
