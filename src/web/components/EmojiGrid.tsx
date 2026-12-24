import { useRef } from 'react';
import { EMOJI } from '../lib/emoji.ts';

export function EmojiGrid({ onPick }: { onPick: (emoji: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const goTo = (index: number): void => {
    const list = scroller.current;
    const group = list?.children[index] as HTMLElement | undefined;
    if (list && group) list.scrollTo({ top: group.offsetTop - list.offsetTop, behavior: 'smooth' });
  };
  return (
    <div className="emoji-grid">
      <div className="emoji-tabs">
        {EMOJI.map((group, i) => (
          <button key={group.name} type="button" aria-label={group.name} title={group.name} onMouseDown={(event) => event.preventDefault()} onClick={() => goTo(i)}>
            {group.icon}
          </button>
        ))}
      </div>
      <div className="emoji-list" ref={scroller}>
        {EMOJI.map((group) => (
          <div key={group.name}>
            <h3>{group.name}</h3>
            <div className="emoji-items">
              {group.items.map((item) => (
                // Clicking here must not take the cursor out of the text box.
                <button key={item} type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => onPick(item)}>
                  {item}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
