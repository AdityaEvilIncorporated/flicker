# @flicker/ui

The one set of components every screen uses. An app needs one line in its CSS, after Tailwind:

```css
@import 'tailwindcss';
@import '@flicker/ui/theme.css';
```

| Need                                                  | Use                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Page frame: header, phone bottom bar, desktop sidebar | `AppShell`                                                                                                                |
| Actions                                               | `Button` (`primary`, `secondary`, `urgent`, `danger`, `quiet`)                                                            |
| Input                                                 | `Field`                                                                                                                   |
| Longer text, one of a few choices                     | `TextArea`, `Select`                                                                                                      |
| Tick any number, or on and off                        | `Checkbox`, `Toggle`                                                                                                      |
| Secondary actions on a phone                          | `Sheet`                                                                                                                   |
| A decision that blocks                                | `Dialog`                                                                                                                  |
| Status, always icon and word                          | `Chip`                                                                                                                    |
| Short confirmation or failure                         | `ToastProvider`, `useToast`                                                                                               |
| Staff PIN                                             | `PinPad`                                                                                                                  |
| Rows of figures                                       | `Table`                                                                                                                   |
| Views of one thing                                    | `Tabs`                                                                                                                    |
| A code to scan                                        | `QrDisplay`                                                                                                               |
| Screen states                                         | `Loading`, `Empty`, `ErrorState`, `OfflineBanner`, `Locked`                                                               |
| Whole pages                                           | `Opening`, `FullPage`, `ServerDown`, `NoInternet`, `Boundary` (a screen that broke), with `TableDrawing` for the pictures |

Colours are tokens (`bg-primary`, `text-on-surface-variant`, `border-outline-variant`). Never write a
hex value in a screen. Dark mode follows the device; `data-theme="light"` or `"dark"` on `<html>`
overrides it. See them all at `/#gallery` in `apps/web`.

## The look

Think of a steel counter with white paper on it. The page is grey, what you read lies on white, and nothing has an outline but a field you type in.

- **One typeface,** Anek, made in Mumbai. `figure` sets its narrow bold cut, for what is read from a distance: a table's name, a token, a total. Not for sentences.
- **Green does something.** Only the main button, links and a switch that is on are green. What is chosen is black (`pick`), what waits is grey (`secondary`).
- **Strong colour means somebody is needed:** marigold for a new order, green for ready food, indigo for a bill, red for late. Free, seated and paid stay quiet.
- `panel` is a sheet of paper. `panel-rows` is a list, which runs from edge to edge on a phone. Put lines between rows (`divide-y divide-outline-variant`), and never a panel in a panel.
- Corners: 4 px for a tag, 8 px for a control, 12 px for a panel. No shadows, no pills, no capitals for labels.

## Waiting and failing

- `Loading` shows nothing for 0.3 seconds, then grey shapes, and after 8 seconds a line with "Try again". A dock's screen names its shape in `ui/dock.ts` (`shape`). Left out, it is a list.
- `ServerDown` and `NoInternet` try again by themselves every 15 to 30 seconds, and when the network is back.
- The code on a broken screen comes from the error's text (`faultCode`), so the same fault has the same code on every device. It is not sent to our server.

## Keys

A control names its key in `aria-keyshortcuts` (`shortcut` on `Button`), and `Shortcuts` clicks it. Nothing else listens, so a key cannot do what a click cannot: it stops at a switched-off button, an open question and a manager's PIN.

- `Control+Enter` is the next step of the page: review, send, make the bill, take the money. It also works while typing.
- `Escape` goes back where the page's header has `escape`. Leave it out where something typed would be lost.
- Letters are for other buttons, and rest while someone types. The menu has `n` New order, `t` Tables, `o` Orders, `b` Bills and `k` Kitchen. No page gives these to anything else: pressed before the page has loaded, they would do something other than what was meant.
- Give no key to what cannot be undone or needs the guest's yes, such as a cancellation or a service charge. A key may open the question.
- At a computer the key is shown on the button, and `?` lists those of the page. Letters can be switched off there, as WCAG 2.1.4 asks.
