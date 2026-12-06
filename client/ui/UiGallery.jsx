/**
 * #/__ui: every design-system primitive with sample data, for visual and keyboard tests.
 * Shown only to Asoldi support (SSO) and local sessions (admin-main.jsx checks /admin/me).
 * Data is fixed (no clock, no randomness) so screenshots are stable.
 */
import { useMemo, useState } from 'react';
import { Inbox, MoreHorizontal, Plus, Trash2 } from 'lucide-react';
import {
  Badge, Banner, Button, Calendar, Card, Checkbox, Combobox, ConfirmDialog, DataTable, DateInput, DateRange, Drawer,
  EmptyState, IconButton, Input, KpiTile, LockBadge, Menu, Modal, MoneyInput, NumberInput, Page, Popover, ProductPicker, RichTextMini,
  RadioGroup, SaveBar, SearchInput, Section, Select, Skeleton, Sparkline, Stack, StatusBadge, Tabs, TabPanel, TagPicker,
  Textarea, Thumbnail, Toggle, Tooltip, ToastProvider, useConfirm, useDirty, useToast,
} from './index.js';
import { formatMinor } from './money.js';
import { paginate, searchRows, sortRows } from './table-model.js';

const ORDER_STATUS = {
  paid: { label: 'Betalt', tone: 'success' },
  pending: { label: 'Venter på betaling', tone: 'warning' },
  refunded: { label: 'Refundert', tone: 'neutral' },
  failed: { label: 'Feilet', tone: 'danger' },
};

const ORDERS = Array.from({ length: 23 }, (_, i) => ({
  id: `o${1001 + i}`,
  number: `#${1001 + i}`,
  customer: ['Kari Nordmann', 'Ola Hansen', 'Ingrid Berg', 'Per Olsen', 'Åse Lie'][i % 5],
  status: ['paid', 'pending', 'paid', 'refunded', 'failed'][i % 5],
  totalMinor: 19900 + i * 12345,
  date: `2026-11-${String(1 + (i % 28)).padStart(2, '0')}`,
}));

const PRODUCTS = [
  { id: 'p1', name: 'Ullgenser', imageUrl: '' },
  { id: 'p2', name: 'Lue i merinoull', imageUrl: '' },
  { id: 'p3', name: 'Votter', imageUrl: '' },
  { id: 'p4', name: 'Skjerf', imageUrl: '' },
];

const DAY = new Date(2026, 10, 10);
const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
const EVENTS = [
  { id: 'b1', title: 'Klipp – Kari', start: at(10, 9), end: at(10, 9, 45), resourceId: 'r1', resourceLabel: 'Sara' },
  { id: 'b2', title: 'Farge – Ola', start: at(10, 9, 30), end: at(10, 11), resourceId: 'r1', resourceLabel: 'Sara', tone: 'info' },
  { id: 'b3', title: 'Skjegg – Per', start: at(10, 13), end: at(10, 13, 30), resourceId: 'r2', resourceLabel: 'Jonas', tone: 'success' },
  { id: 'b4', title: 'Klipp – Åse', start: at(12, 10), end: at(12, 10, 45), resourceId: 'r2', resourceLabel: 'Jonas' },
];
const RESOURCES = [{ id: 'r1', label: 'Sara' }, { id: 'r2', label: 'Jonas' }];

function Demo({ title, children }) {
  return (
    <Card title={title} className="mb-4" data-gallery={title}>
      {children}
    </Card>
  );
}

function SettingsDemo() {
  const initial = useMemo(() => ({ name: 'Nettbutikken', email: 'post@example.com' }), []);
  const [saved, setSaved] = useState(initial);
  const [form, setForm] = useState(initial);
  const dirty = useDirty(saved, form);
  const toast = useToast();
  return (
    <>
      <SaveBar dirty={dirty} onSave={() => { setSaved(form); toast.show({ tone: 'success', message: 'Lagret' }); }} onDiscard={() => setForm(saved)} />
      <Stack gap={3}>
        <Input label="Butikknavn" value={form.name} onChange={(v) => setForm({ ...form, name: v })} />
        <Input label="E-post" type="email" value={form.email} onChange={(v) => setForm({ ...form, email: v })} hint="Kundene svarer hit" />
      </Stack>
    </>
  );
}

function GalleryContent() {
  const toast = useToast();
  const [confirm, confirmElement] = useConfirm();
  const [tab, setTab] = useState('all');
  const [text, setText] = useState('Hei');
  const [richText, setRichText] = useState('<p>Varm lue i merinoull.</p>');
  const [area, setArea] = useState('');
  const [select, setSelect] = useState('nb');
  const [query, setQuery] = useState('');
  const [num, setNum] = useState(15);
  const [money, setMoney] = useState(149950);
  const [date, setDate] = useState('2026-11-10');
  const [range, setRange] = useState({ from: '2026-11-01', to: '2026-11-30' });
  const [on, setOn] = useState(true);
  const [check, setCheck] = useState(false);
  const [radio, setRadio] = useState('pickup');
  const [combo, setCombo] = useState('normal');
  const [tags, setTags] = useState(['nyhet']);
  const [products, setProducts] = useState(['p1']);
  const [modal, setModal] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [tableQuery, setTableQuery] = useState('');
  const [chip, setChip] = useState('all');
  const [sort, setSort] = useState({ key: 'number', dir: 'asc' });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState([]);
  const [view, setView] = useState('week');
  const [calDate, setCalDate] = useState(DAY);

  const columns = [
    { key: 'number', label: 'Ordre', sortable: true, primary: true },
    { key: 'customer', label: 'Kunde', sortable: true },
    { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} map={ORDER_STATUS} />, searchable: false },
    { key: 'totalMinor', label: 'Sum', sortable: true, align: 'right', render: (r) => `${formatMinor(r.totalMinor)} kr`, searchable: false },
    { key: 'date', label: 'Dato', sortable: true, hideOnMobile: true },
  ];
  const filtered = searchRows(ORDERS.filter((o) => chip === 'all' || o.status === chip), tableQuery, columns);
  const pageData = paginate(sortRows(filtered, sort, columns), page, 10);

  return (
    <Page title="Designsystem" subtitle="Alle byggeklosser i admin, med eksempeldata." actions={<Button variant="primary" icon={Plus} onClick={() => toast.show({ tone: 'success', message: 'Produkt lagret' })}>Vis melding</Button>}>
      <Demo title="Knapper">
        <Stack direction="row" gap={2} wrap align="center">
          <Button variant="primary">Lagre</Button>
          <Button>Avbryt</Button>
          <Button variant="plain">Mer</Button>
          <Button variant="danger" icon={Trash2}>Slett</Button>
          <Button variant="danger-soft">Refunder</Button>
          <Button loading>Lagrer</Button>
          <Button disabled>Ikke tilgjengelig</Button>
          <IconButton label="Flere valg" icon={MoreHorizontal} variant="secondary" />
          <Tooltip text="Opprett et nytt produkt"><Button icon={Plus}>Nytt</Button></Tooltip>
        </Stack>
      </Demo>

      <Demo title="Merker">
        <Stack direction="row" gap={2} wrap>
          <Badge>Utkast</Badge>
          <Badge tone="info">Ny</Badge>
          <Badge tone="success">Aktiv</Badge>
          <Badge tone="warning">Lavt lager</Badge>
          <Badge tone="danger">Feilet</Badge>
          <Badge tone="accent">Kampanje</Badge>
          <StatusBadge status="paid" map={ORDER_STATUS} />
          <StatusBadge status="whatever" map={ORDER_STATUS} />
          <LockBadge text="Inkludert i Tier 3" />
        </Stack>
      </Demo>

      <Demo title="Skjemafelt">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Input label="Tittel" value={text} onChange={setText} required />
          <Input label="Nettadresse" value="" onChange={() => {}} error="Skriv en gyldig adresse" />
          <Textarea label="Beskrivelse" value={area} onChange={setArea} hint="Vises på produktsiden" />
          <Select label="Språk" value={select} onChange={setSelect} options={[{ value: 'nb', label: 'Norsk' }, { value: 'en', label: 'Engelsk' }]} />
          <SearchInput label="Søk i produkter" value={query} onChange={setQuery} placeholder="Søk" />
          <NumberInput label="Forberedelsestid" value={num} onChange={setNum} min={0} max={240} suffix="min" />
          <MoneyInput label="Pris" valueMinor={money} onChange={setMoney} hint={`Lagret som ${money ?? '–'} øre`} />
          <DateInput label="Dato" value={date} onChange={setDate} />
          <DateRange label="Periode" value={range} onChange={setRange} presets={[{ id: 'nov', label: 'November', from: '2026-11-01', to: '2026-11-30' }, { id: 'des', label: 'Desember', from: '2026-12-01', to: '2026-12-31' }]} className="md:col-span-2" />
        </div>
      </Demo>

      <Demo title="Valg">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Toggle label="Rabatter" hint="Rabattkoder i kassen" checked={on} onChange={setOn} />
          <Stack gap={2}>
            <Checkbox label="Send kvittering" checked={check} onChange={setCheck} />
            <Checkbox label="Velg alle" checked={false} indeterminate onChange={() => {}} />
          </Stack>
          <RadioGroup label="Levering" name="delivery" value={radio} onChange={setRadio} options={[{ value: 'pickup', label: 'Henting' }, { value: 'delivery', label: 'Levering' }, { value: 'dineIn', label: 'Spise inne', disabled: true }]} />
        </div>
      </Demo>

      <Demo title="Velgere">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <Combobox label="Katalogtype" options={[{ value: 'normal', label: 'Vanlig' }, { value: 'tiers', label: 'Planer' }, { value: 'menu', label: 'Meny' }]} value={combo} onChange={setCombo} />
          <TagPicker label="Tagger" value={tags} onChange={setTags} suggestions={['nyhet', 'salg', 'ull', 'vinter']} />
          <ProductPicker label="Anbefalte produkter" value={products} onChange={setProducts} known={PRODUCTS} search={async (q) => PRODUCTS.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()))} />
        </div>
      </Demo>

      <Demo title="Rik tekst">
        <RichTextMini label="Produktbeskrivelse" value={richText} onChange={setRichText} hint="Overskrifter, lister og lenker." />
      </Demo>

      <Demo title="Faner">
        <Tabs label="Ordrefilter" idBase="gallery-tabs" value={tab} onChange={setTab} tabs={[{ id: 'all', label: 'Alle', count: 23 }, { id: 'unfulfilled', label: 'Ikke sendt', count: 4 }, { id: 'unpaid', label: 'Ubetalt' }, { id: 'abandoned', label: 'Forlatte kasser', disabled: true }]} />
        <TabPanel idBase="gallery-tabs" id={tab}><p className="text-sm text-muted">{`Viser: ${tab}`}</p></TabPanel>
      </Demo>

      <Demo title="Dialoger og menyer">
        <Stack direction="row" gap={2} wrap>
          <Button onClick={() => setModal(true)} data-testid="open-modal">Åpne dialog</Button>
          <Button onClick={() => setDrawer(true)} data-testid="open-drawer">Åpne skuff</Button>
          <Button variant="danger-soft" onClick={() => setConfirmOpen(true)} data-testid="open-confirm">Slett ordre</Button>
          <Button onClick={async () => toast.show(await confirm({ title: 'Arkivere produktet?', message: 'Produktet skjules i butikken.', confirmLabel: 'Arkiver' }) ? 'Arkivert' : 'Avbrutt')} data-testid="open-use-confirm">Arkiver (useConfirm)</Button>
          <Popover label="Filter" trigger={(props) => <Button {...props} data-testid="open-popover">Filter</Button>}>
            {(close) => (
              <Stack gap={2}>
                <Checkbox label="Bare betalte" checked={false} onChange={() => {}} />
                <Button size="sm" variant="primary" onClick={close}>Bruk</Button>
              </Stack>
            )}
          </Popover>
          <Menu label="Handlinger" items={[{ id: 'print', label: 'Skriv ut', onSelect: () => toast.show('Skriver ut') }, { id: 'ship', label: 'Merk som sendt', onSelect: () => toast.show('Sendt') }, { id: 'off', label: 'Ikke tilgjengelig', disabled: true }, { id: 'delete', label: 'Slett', tone: 'danger', onSelect: () => toast.show({ tone: 'danger', message: 'Slettet' }) }]} />
        </Stack>
        <Modal open={modal} title="Rediger produkt" onClose={() => setModal(false)} footer={<><Button onClick={() => setModal(false)}>Avbryt</Button><Button variant="primary" onClick={() => setModal(false)}>Lagre</Button></>}>
          <Input label="Navn" value={text} onChange={setText} />
        </Modal>
        <Drawer open={drawer} title="Ordre #1001" onClose={() => setDrawer(false)}>
          <p className="text-sm text-fg">Kari Nordmann bestilte 2 varer.</p>
        </Drawer>
        <ConfirmDialog open={confirmOpen} title="Slette ordre #1001?" message="Dette kan ikke angres." confirmLabel="Slett" tone="danger" onConfirm={() => { setConfirmOpen(false); toast.show({ tone: 'danger', message: 'Ordren er slettet' }); }} onCancel={() => setConfirmOpen(false)} />
        {confirmElement}
      </Demo>

      <Demo title="Tilbakemelding">
        <Stack gap={3}>
          <Banner tone="info" title="Ny versjon">Admin er oppdatert.</Banner>
          <Banner tone="success">Betalinger er klare.</Banner>
          <Banner tone="warning" title="Mangler fraktsoner">Kunder utenfor sonene kan ikke bestille.</Banner>
          <Banner tone="danger" title="Betaling feilet">Stripe svarte ikke.</Banner>
          <Skeleton lines={3} />
          <EmptyState icon={Inbox} title="Ingen meldinger ennå" text="Meldinger fra kontaktskjemaet havner her." action={<Button variant="primary">Se skjemaer</Button>} />
        </Stack>
      </Demo>

      <Demo title="Tabell">
        <DataTable
          label="Ordrer"
          columns={columns}
          rows={pageData.rows}
          search={{ value: tableQuery, onChange: (v) => { setTableQuery(v); setPage(1); }, label: 'Søk i ordrer', placeholder: 'Søk etter kunde eller ordre' }}
          filters={{ label: 'Status', chips: [{ id: 'all', label: 'Alle' }, { id: 'paid', label: 'Betalt' }, { id: 'pending', label: 'Venter' }], value: chip, onChange: (v) => { setChip(v); setPage(1); } }}
          sort={sort}
          onSortChange={setSort}
          pagination={{ page: pageData.page, pageSize: 10, total: pageData.total, onPageChange: setPage }}
          selectable
          selected={selected}
          onSelectedChange={setSelected}
          bulkActions={[{ id: 'ship', label: 'Merk som sendt', onSelect: (ids) => toast.show(`${ids.length} merket som sendt`) }, { id: 'delete', label: 'Slett', tone: 'danger', onSelect: () => setConfirmOpen(true) }]}
          onRowClick={() => setDrawer(true)}
        />
      </Demo>

      <Demo title="Nøkkeltall">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <KpiTile label="Nettbestillinger i dag" value="12" delta={{ text: '+3 fra i går', direction: 'up' }} trend={[3, 5, 4, 8, 6, 9, 12]} />
          <KpiTile label="Omsetning 30 dager" value="48 210 kr" delta={{ text: '−4 % fra forrige periode', direction: 'down' }} href="#/orders" />
          <KpiTile label="Besøk 30 dager" value="1 904" hint="Uten informasjonskapsler" />
        </div>
        <div className="mt-3 flex items-center gap-3">
          <Sparkline values={[1, 3, 2, 5, 4, 6]} label="Salg siste 6 dager, stigende" />
          <Thumbnail src="" alt="Ullgenser" />
          <Thumbnail src="" alt="" size="sm" />
        </div>
      </Demo>

      <Demo title="Kalender">
        <Calendar view={view} date={calDate} events={EVENTS} resources={RESOURCES} onViewChange={setView} onDateChange={setCalDate} onEventClick={(e) => toast.show(e.title)} onSlotClick={(s) => toast.show(`Ny avtale ${s.start.getHours()}:${String(s.start.getMinutes()).padStart(2, '0')}`)} />
      </Demo>

      <Demo title="Lagrelinje">
        <Section title="Generelt" description="Endre et felt for å se lagrelinjen.">
          <SettingsDemo />
        </Section>
      </Demo>
    </Page>
  );
}

/** The #/__ui page. */
export default function UiGallery() {
  return (
    <ToastProvider>
      <div className="min-h-screen bg-canvas">
        <GalleryContent />
      </div>
    </ToastProvider>
  );
}
