import { Field, TextArea } from '@flicker/ui';

/**
 * A plain form, because the site sends no scripts. It goes to `apps/api/src/enquiries`, which shows it
 * in the admin panel and answers with the page to go to.
 */
export function EnquiryForm({
  about,
  submit,
  message,
  needed = false,
}: {
  about: 'contact' | 'demo' | 'pricing' | 'help';
  submit: string;
  /** The question above the large box. */
  message: string;
  /** Whether that box must be filled in. */
  needed?: boolean;
}) {
  return (
    <form method="post" action="/api/enquiries" className="flex flex-col gap-4">
      <input type="hidden" name="about" value={about} />
      <Field label="Your name" name="name" required maxLength={120} autoComplete="name" />
      <Field
        label="Phone number or email"
        name="reach"
        required
        maxLength={200}
        pattern="[^\s@]+@[^\s@]+|\+?[\d \(\)\-]{7,30}"
        title="A phone number or an email address"
      />
      <Field
        label="Restaurant and city (optional)"
        name="restaurant"
        maxLength={200}
        autoComplete="organization"
      />
      <TextArea
        label={needed ? message : `${message} (optional)`}
        name="message"
        required={needed}
        maxLength={2000}
      />
      {/* Nobody sees this box. Programs that fill in every box do. */}
      <div hidden>
        <label>
          Leave this empty
          <input name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <button
        type="submit"
        className="inline-flex min-h-touch cursor-pointer items-center justify-center self-start rounded border border-primary bg-primary px-5 py-2 text-label-lg text-on-primary"
      >
        {submit}
      </button>
      <p className="text-caption text-on-surface-variant">
        We use this only to answer you. See our{' '}
        <a href="/privacy" className="underline">
          privacy policy
        </a>
        .
      </p>
    </form>
  );
}
