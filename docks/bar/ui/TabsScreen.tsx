import { leaveTo, useSignedIn, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { billOf } from '../calc';
import { Foot, Hint, Line, LIST, OfflineNote, PAGE, Waiting } from './common';
import { onTab, rupees, tabHref, TABS_HREF, tabTitle, whenText, type Tab } from './model';
import { SellingNote, useBar, useClock } from './now';
import { PourPage } from './Pour';
import { TabPage } from './TabPage';

/** Open tabs, and the pages of one. Also without internet, apart from the bill. */
export default function TabsScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { can } = useSignedIn();
  const { data, error, reload, loadedAt, tabs, unsent } = useBar();
  const at = useClock();
  const [page = '', id = '', step = ''] = rest.split('/');
  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="Bar tabs" {...(page === '' ? {} : { back: TABS_HREF })} />
        <Waiting error={error} reload={reload} />
      </div>
    );
  }
  const props = { now: data, unsent, reload };
  if (page === 'new' && canChange) return <PourPage key="new" tab={undefined} {...props} />;
  if (page === 't' && id !== '') {
    const tab = tabs.find((one) => one.id === id);
    if (step === 'add' && tab && !tab.bill && canChange) {
      return <PourPage key={id} tab={tab} {...props} />;
    }
    return <TabPage key={id} tab={tab} canChange={canChange} canFinish={canFinish} {...props} />;
  }
  return (
    <div className={PAGE}>
      <PageHeader title="Bar tabs" />
      <OfflineNote since={loadedAt}>
        You can open tabs and add drinks. Bills need the internet.
      </OfflineNote>
      <SellingNote now={data} at={at} isOwner={can('subscription.manage')} />
      {unsent > 0 && <Hint>What you saved here sends when the internet is back.</Hint>}
      {tabs.length === 0 ? (
        <Empty title="No open tabs">A tab opens with the first drinks.</Empty>
      ) : (
        <ul aria-label="Open tabs" className={LIST}>
          {tabs.map((tab) => (
            <Line
              key={tab.id}
              href={tabHref(tab.id)}
              name={tabTitle(tab)}
              under={<Under tab={tab} />}
              end={
                <span className="figure text-title">{rupees(billOf(onTab(tab)).totalPaise)}</span>
              }
            />
          ))}
        </ul>
      )}
      {canChange && (
        <Foot>
          <Button block onClick={() => leaveTo(`${TABS_HREF}/new`)}>
            New tab
          </Button>
        </Foot>
      )}
    </div>
  );
}

function Under({ tab }: { tab: Tab }) {
  const count = onTab(tab).reduce((sum, one) => sum + one.count, 0);
  const drinks = count === 1 ? '1 drink' : `${count} drinks`;
  return tab.bill
    ? `Bill ${tab.bill.number}, not paid`
    : `${drinks}, since ${whenText(tab.openedAt)}`;
}
