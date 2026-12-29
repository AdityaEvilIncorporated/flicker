import { parseSiteText, type Inline } from '@flicker/schemas';
import { Fragment } from 'react';

const words = (parts: Inline[]) =>
  parts.map((part, at) =>
    typeof part === 'string' ? (
      <Fragment key={at}>{part}</Fragment>
    ) : (
      // Looks like the link it will be. A preview goes nowhere.
      <span key={at} className="underline">
        {part.text}
      </span>
    ),
  );

/** The text as visitors will see it. Built from the same blocks as the public page. */
export function SiteText({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      {parseSiteText(text).map((block, at) => {
        if (block.type === 'heading') {
          return (
            <h4 key={at} className="pt-1 text-title">
              {block.text}
            </h4>
          );
        }
        if (block.type === 'list') {
          return (
            <ul key={at} className="list-disc pl-6">
              {block.items.map((item, n) => (
                <li key={n}>{words(item)}</li>
              ))}
            </ul>
          );
        }
        return <p key={at}>{words(block.parts)}</p>;
      })}
    </div>
  );
}
