import type { Block } from '@flicker/schemas';
import { useServer } from '@flicker/dock-sdk/ui';
import { Page, Waiting } from '../base/parts';
import { AGREEMENT_PATH, capital, day, TEXTS, type PublishedText, type TextPage } from './data';

type Inline = Extract<Block, { type: 'text' }>['parts'][number];

const words = (parts: readonly Inline[]) =>
  parts.map((part, i) =>
    typeof part === 'string' ? (
      part
    ) : (
      <a key={i} className="underline" href={part.href} target="_blank" rel="noreferrer">
        {part.text}
      </a>
    ),
  );

/** One version of a text, in the words it had, whatever was published since. */
export function PublishedTextPage({
  page,
  number,
  back,
}: {
  page: TextPage;
  number: number;
  back: string;
}) {
  const { data, error, reload } = useServer<PublishedText>(
    `${AGREEMENT_PATH}/texts/${page}/${number}`,
  );
  return (
    <Page back={back}>
      <div>
        <h2 className="text-headline">
          {capital(TEXTS.find((t) => t.page === page)?.name ?? 'Text')}
        </h2>
        {data && (
          <p className="text-on-surface-variant">
            Version {data.number}, published on {day(data.publishedAt)}
          </p>
        )}
      </div>
      {data ? (
        <div className="flex flex-col gap-3 wrap-anywhere">
          {data.blocks.map((block, i) =>
            block.type === 'heading' ? (
              <h3 key={i} className="mt-2 text-title">
                {block.text}
              </h3>
            ) : block.type === 'list' ? (
              <ul key={i} className="list-disc pl-5">
                {block.items.map((item, n) => (
                  <li key={n}>{words(item)}</li>
                ))}
              </ul>
            ) : (
              <p key={i}>{words(block.parts)}</p>
            ),
          )}
        </div>
      ) : (
        <Waiting error={error} retry={reload} />
      )}
    </Page>
  );
}
