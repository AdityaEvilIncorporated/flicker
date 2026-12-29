# @flicker/ui

The one set of components every screen uses. An app needs one line in its CSS, after Tailwind:

```css
@import 'tailwindcss';
@import '@flicker/ui/theme.css';
```

| Need | Use |
|---|---|
| Page frame: header, phone bottom bar, desktop sidebar | `AppShell` |
| Actions | `Button` (`primary`, `secondary`, `urgent`, `danger`, `quiet`) |
| Input | `Field` |
| Longer text, one of a few choices | `TextArea`, `Select` |
| Tick any number, or on and off | `Checkbox`, `Toggle` |
| Secondary actions on a phone | `Sheet` |
| A decision that blocks | `Dialog` |
| Status, always icon and word | `Chip` |
| Short confirmation or failure | `ToastProvider`, `useToast` |
| Staff PIN | `PinPad` |
| Rows of figures | `Table` |
| Views of one thing | `Tabs` |
| A code to scan | `QrDisplay` |
| Screen states | `Loading`, `Empty`, `ErrorState`, `OfflineBanner`, `Locked` |

Colours are tokens (`bg-primary`, `text-on-surface-variant`, `border-outline-variant`). Never write a
hex value in a screen. Dark mode follows the device; `data-theme="light"` or `"dark"` on `<html>`
overrides it. See them all at `/#gallery` in `apps/web`.
