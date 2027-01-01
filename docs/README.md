# Pebble project guide

| Question | Start here |
| --- | --- |
| What belongs in the mobile release? | [Launch scope](product/LAUNCH-SCOPE.md) |
| How should it behave? | [Design decisions](DESIGN.md) and [route plan](UI-PLAN.md) |
| Can the app do it today? | [Feature status](product/FEATURE-STATUS.md) |
| What can I reuse? | [Pebble UI](../frontend/src/design/README.md) |
| How do I review a flow? | [Prototype handoff](../prototypes/HANDOFF.md) |
| Where should I work? | [Worktrees](WORKTREES.md) and [development setup](../README.md) |
| How do I change data? | [Backend modules](../backend/README.md) and [shared contracts](../shared/) |
| How do we operate it? | [Deployment](DEPLOY.md), [Android](ANDROID-RELEASE.md), [safety](SAFETY-OPERATIONS.md) and [legal](LEGAL-HANDOFF.md) |

[Architecture](ARCHITECTURE.md), [rebuild](REBUILD.md) and [data migration](DATA-MIGRATION.md)
explain the backend transition. [Contract notes](contract/README.md) describe the
retired backend. The [previous design](archive/PREVIOUS-DESIGN.md) and
[previous UI plan](archive/PREVIOUS-UI-PLAN.md) help maintain existing screens.
Keep historical records separate from approved launch instructions.

A change to a launch decision belongs in DESIGN.md. Update the feature row when
the implementation changes and link to the code or test that demonstrates it.
