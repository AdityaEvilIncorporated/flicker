import { Page } from '../base/parts';
import type { Person } from '../session';
import Activity from './Activity';
import Alerts from './Alerts';
import Data from './Data';
import Install from './Install';
import Queue from './Queue';
import Review from './Review';
import type { RecordsRoute } from './route';
import Scan from './Scan';
import Send from './Send';
import Update from './Update';

/** Loaded only when one of these pages is opened. */
export default function RecordsPages({ route, person }: { route: RecordsRoute; person: Person }) {
  const { role, permissions } = person;
  const allowed =
    route.page === 'data'
      ? role === 'owner'
      : route.page === 'activity'
        ? permissions.includes('reports.view')
        : true;
  const pages = {
    queue: Queue,
    review: Review,
    send: Send,
    scan: Scan,
    alerts: Alerts,
    activity: Activity,
    data: Data,
    install: Install,
    update: Update,
  };
  const Shown = pages[route.page];
  return (
    <Page back={route.back}>
      {/* The address can be typed. The server refuses on its own as well. */}
      {allowed ? <Shown key={route.page} /> : <p>You are not allowed to see this.</p>}
    </Page>
  );
}
