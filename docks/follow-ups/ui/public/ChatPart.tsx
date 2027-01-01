import { callServer, type PartProps } from '@flicker/dock-sdk/ui';
import { useEffect, useState } from 'react';

interface Chat {
  readonly link: string;
  /** The name that WhatsApp shows for our number. */
  readonly from: string | null;
  readonly restaurant: string;
}

/**
 * "Get messages on WhatsApp", on a page with a restaurant's code. It opens WhatsApp with a text that the
 * guest sends, and that is their yes. Shows nothing where messages do not go out by themselves.
 */
export default function ChatPart({ context }: PartProps) {
  const code = context['code'] ?? '';
  const [chat, setChat] = useState<Chat | null>(null);
  useEffect(() => {
    let gone = false;
    const at = `/api/public/${encodeURIComponent(code)}`;
    const ask = async () => {
      const { docks } = await callServer<{ docks: readonly string[] }>(at, { quiet: true });
      if (!docks.includes('follow-ups')) return;
      const found = await callServer<{ chat: Chat | null }>(`${at}/docks/follow-ups/chat`, {
        quiet: true,
      });
      if (!gone) setChat(found.chat);
    };
    // The page is complete without it.
    ask().catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [code]);
  if (chat === null) return null;
  return (
    <section aria-label="Messages on WhatsApp" className="flex flex-col gap-2 pt-4">
      <a
        href={chat.link}
        target="_blank"
        rel="noreferrer"
        className="flex min-h-touch items-center justify-center rounded bg-surface-high px-4 text-label-lg"
      >
        Get messages on WhatsApp
      </a>
      <p className="text-caption text-on-surface-variant">
        {chat.restaurant} can then thank you after a visit, write when you have been away and wish
        you on your birthday. {chat.from === null ? 'They come' : `They come from ${chat.from},`}{' '}
        which writes for many restaurants. Answer STOP to end them.
      </p>
    </section>
  );
}
