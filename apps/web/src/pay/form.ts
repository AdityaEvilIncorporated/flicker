import '../main.css';
import { checkHash, START_KEY, type Start } from './start';

// The payment service's form, on a page of its own: only this page may load a script from outside
// (infra/edge/_headers_pay). It knows nothing but the order. What became of it our server finds out.

const SCRIPT = 'https://checkout.razorpay.com/v1/checkout.js';

interface Form {
  open(): void;
}
declare global {
  interface Window {
    Razorpay?: new (options: object) => Form;
  }
}

function read(): Start | undefined {
  try {
    const start = JSON.parse(sessionStorage.getItem(START_KEY) ?? 'null') as Start | null;
    return start ?? undefined;
  } catch {
    return undefined;
  }
}
const words = document.getElementById('words');
const say = (text: string) => {
  if (words) words.textContent = text;
};
/** Replaces this page, so that the back button does not open the form again. */
function leave(id: string, left: boolean) {
  sessionStorage.removeItem(START_KEY);
  window.location.replace(`/${checkHash(id, left)}`);
}

function open(start: Start) {
  if (window.Razorpay === undefined) {
    say('The payment form did not load. Nothing was charged. Go back and try again.');
    return;
  }
  new window.Razorpay({
    key: start.keyId,
    order_id: start.orderId,
    amount: start.amountPaise,
    currency: 'INR',
    name: document.title,
    ...(start.customerId !== null ? { customer_id: start.customerId } : {}),
    ...(start.recurring ? { recurring: '1' } : {}),
    handler: () => leave(start.id, false),
    modal: { ondismiss: () => leave(start.id, true), confirm_close: true },
  }).open();
  say('Pay in the form that has opened.');
}

const start = read();
if (start === undefined) {
  say('There is nothing to pay here. Go back to your plan.');
} else {
  const back = document.getElementById('back');
  back?.setAttribute('href', `/${checkHash(start.id, true)}`);
  const script = document.createElement('script');
  script.src = SCRIPT;
  script.onload = () => open(start);
  script.onerror = () => open(start);
  document.head.append(script);
}
