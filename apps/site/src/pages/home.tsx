import { TableOfScreens } from '../drawing';
import { LinkButton, PlainLink } from '../parts';
import { signupUrl, type Settings } from '../settings';
import { FeatureList } from './features';

const HEADING = 'figure text-4xl leading-none lg:text-5xl lg:leading-none';

export function Home(settings: Settings) {
  const signup = signupUrl(settings);
  return (
    <div className="flex flex-col gap-14 lg:gap-16 lg:pt-6">
      <div className="flex flex-col gap-9 lg:gap-13">
        <div className="grid gap-4 lg:grid-cols-[1.75fr_1fr] lg:items-end lg:gap-12">
          <h1 className="figure text-[3.25rem] leading-[0.98] text-balance lg:text-[5.5rem] lg:leading-[0.95]">
            Take only the features your restaurant needs.
          </h1>
          <div className="flex flex-col gap-5">
            <p className="text-[1.0625rem] leading-6.5 lg:text-lg lg:leading-7">
              Menu, QR ordering, tables and kitchen for cafes and restaurants in India. It runs in
              the browser on the phones you already have.
            </p>
            <div className="flex flex-col gap-x-6 gap-y-2 sm:flex-row sm:items-center">
              {signup && <LinkButton href={signup}>Sign up</LinkButton>}
              <PlainLink href="/features">See the features</PlainLink>
            </div>
          </div>
        </div>
        <TableOfScreens />
      </div>

      <section className="grid gap-6 lg:grid-cols-[18rem_1fr] lg:gap-18">
        <div className="flex flex-col gap-3">
          <h2 className={HEADING}>What you can take</h2>
          <p className="text-body-lg text-on-surface-variant">
            Start with one. Add or drop the others later. QR ordering needs Menu, the rest work
            alone.
          </p>
        </div>
        <FeatureList under="h3" />
      </section>

      <section className="grid gap-4 pb-8 lg:grid-cols-[18rem_1fr] lg:gap-18">
        <h2 className={HEADING}>How it starts</h2>
        <div className="flex max-w-2xl flex-col items-start gap-3 text-[1.0625rem] leading-6.5 lg:text-lg lg:leading-7">
          {signup ? (
            <>
              <p>
                Sign-up is open. Give your email and pick your features. We check each restaurant by
                hand, then send you a price for what you picked. Nothing is charged before you agree
                to it.
              </p>
              <PlainLink href={signup}>Sign up</PlainLink>
            </>
          ) : (
            <>
              <p>
                Tell us which features you want. We send you a price for what you picked. Nothing is
                charged before you agree to it.
              </p>
              <PlainLink href="/contact">Contact us</PlainLink>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
