import { ReasonButton } from './parts';

const because = (reason: string) => ({ reason });
const HINT = 'The restaurant does not see it.';

/** Turns ordering in the app off or on again, with a reason. `path` is where the switch is. */
export function OrderingSwitch({
  path,
  off,
  everyone = false,
  onDone,
}: {
  path: string;
  off: boolean;
  everyone?: boolean;
  onDone: () => void;
}) {
  if (off) {
    return (
      <ReasonButton
        asLink={everyone}
        label={everyone ? 'Turn on for everyone' : 'Turn on again'}
        action="Turn on"
        path={`${path}/start`}
        body={because}
        hint={HINT}
        done="Ordering in the app is on"
        onDone={onDone}
      >
        {everyone
          ? 'Diners can order in the app again, except at restaurants that were turned off one by one.'
          : 'Diners can order in the app here again.'}
      </ReasonButton>
    );
  }
  return (
    <ReasonButton
      asLink={everyone}
      label={everyone ? 'Turn off for everyone' : 'Turn off ordering in the app'}
      action="Turn off"
      look="danger"
      path={`${path}/stop`}
      body={because}
      hint={HINT}
      done="Ordering in the app is off"
      onDone={onDone}
    >
      Diners cannot send table or takeaway orders in the app from this moment
      {everyone ? ', at any restaurant' : ''}. They still see the menu, WhatsApp if the restaurant
      uses it, and can call a waiter. Orders already sent go on.
    </ReasonButton>
  );
}
