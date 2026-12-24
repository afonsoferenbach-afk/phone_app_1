import { Lock, MonitorSmartphone, UserPlus, Users } from 'lucide-react';
import { APP_NAME } from '../../shared/brand.ts';
import { Logo } from '../components/Logo.tsx';
import { navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';
import { FirstSteps } from './FirstSteps.tsx';

/** Fills the large space next to the list while no chat is open. */
export function Welcome() {
  const hasServices = useApp((state) => Object.keys(state.providers).length > 0);
  const hasChats = useApp((state) => Object.keys(state.chats).length > 0);
  return (
    <div className="welcome">
      <div className="welcome-main">
        <Logo size={88} />
        {hasChats ? (
          <>
            <h2>Pick a chat, or start something new</h2>
            <div className="welcome-actions">
              <button type="button" onClick={() => navigate({ panel: 'new-contact' })}>
                <UserPlus size={24} strokeWidth={1.7} aria-hidden /> New contact
              </button>
              <button type="button" onClick={() => navigate({ panel: 'new-group' })}>
                <Users size={24} strokeWidth={1.7} aria-hidden /> New group
              </button>
              <button type="button" onClick={() => navigate({ panel: 'devices' })}>
                <MonitorSmartphone size={24} strokeWidth={1.7} aria-hidden /> Use on your phone
              </button>
            </div>
          </>
        ) : (
          <FirstSteps hasServices={hasServices} />
        )}
      </div>
      <p className="welcome-note">
        <Lock size={13} aria-hidden /> Your chats are stored on the computer that runs {APP_NAME}.
      </p>
    </div>
  );
}
