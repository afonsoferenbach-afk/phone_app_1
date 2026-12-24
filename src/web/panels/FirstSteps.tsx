import { KeyRound, MessageSquarePlus, MonitorSmartphone } from 'lucide-react';
import { APP_NAME } from '../../shared/brand.ts';
import { Button } from '../components/ui.tsx';
import { navigate } from '../lib/router.ts';

/** What to do first, shown as long as there are no chats. */
export function FirstSteps({ hasServices }: { hasServices: boolean }) {
  return (
    <div className="first-steps">
      <h2>{hasServices ? 'Start your first chat' : `Welcome to ${APP_NAME}`}</h2>
      <p>
        {hasServices
          ? 'Every AI model is a contact here. Pick one and say hello.'
          : 'Chat with Claude, GPT, Gemini or a model on your own computer, as if they were contacts.'}
      </p>
      {hasServices ? (
        <Button icon={MessageSquarePlus} onClick={() => navigate({ panel: 'contacts' })}>
          Choose a model
        </Button>
      ) : (
        <>
          <Button icon={KeyRound} onClick={() => navigate({ panel: 'add-service' })}>
            Connect your first AI
          </Button>
          <Button kind="quiet" icon={MonitorSmartphone} onClick={() => navigate({ panel: 'devices' })}>
            Open it on your phone
          </Button>
        </>
      )}
    </div>
  );
}
