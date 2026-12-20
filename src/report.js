// End-of-tour reports: a PDF for reading and printing, and a CSV for spreadsheets.
import { getDoc, getDocs, query, orderBy } from 'firebase/firestore';
import * as data from './data.js';
import { byTime } from './ui.js';

const fmt = (ts) => {
  const d = ts?.toDate?.();
  return d ? d.toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
};

// Gathers everything about a tour that a manager can see.
export async function gatherTour(t, staffList) {
  const nameOf = (uid) => staffList.find((s) => s.id === uid)?.name || '';
  const tour = (await getDoc(data.tourRef(t))).data();
  const coachSnap = await getDocs(data.coachesCol(t));
  const events = (await getDocs(query(data.eventsCol(t), orderBy('at')))).docs.map((d) => d.data());
  const coaches = [];
  for (const d of coachSnap.docs) {
    const c = { id: d.id, ...d.data() };
    c.stops = (await getDocs(data.stopsCol(t, c.id))).docs.map((s) => ({ id: s.id, ...s.data() })).sort(byTime);
    c.events = events.filter((e) => e.coachId === c.id);
    c.messages = (await getDocs(query(data.messagesCol(t, data.coachChatId(c.id)), orderBy('sentAt')))).docs.map((m) => m.data());
    c.staff = { lead: nameOf(c.leadId), alt: nameOf(c.altLeadId), assistant: nameOf(c.assistantId) };
    coaches.push(c);
  }
  coaches.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const broadcasts = (await getDocs(query(data.messagesCol(t, data.BROADCAST), orderBy('sentAt')))).docs.map((m) => m.data());
  return { tour, coaches, broadcasts };
}

const fileName = (tour, ext) => `${tour.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-')}-report.${ext}`;

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function downloadPdf(t, staffList) {
  const [{ jsPDF }, { autoTable }, report] = await Promise.all([import('jspdf'), import('jspdf-autotable'), gatherTour(t, staffList)]);
  const { tour, coaches, broadcasts } = report;
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const ink = [35, 31, 32];
  const yellow = [252, 236, 0];
  const head = { fillColor: ink, textColor: yellow, fontStyle: 'bold' };
  const pageW = doc.internal.pageSize.getWidth();

  const banner = (title, sub) => {
    doc.setFillColor(...ink).rect(0, 0, pageW, 24, 'F');
    doc.setTextColor(...yellow).setFont('helvetica', 'bold').setFontSize(16).text(title, 12, 11);
    doc.setFontSize(10).setFont('helvetica', 'normal').text(sub, 12, 18);
    doc.setTextColor(0);
  };

  banner(`Champion Brass · ${tour.name}`, `Tour Connect report · starts ${tour.startDate} · status ${tour.status} · printed ${new Date().toLocaleString('en-GB')}`);
  autoTable(doc, {
    startY: 30, headStyles: head,
    head: [['Coach', 'Lead', 'Alt lead', 'Assistant', 'Stops done', 'Last headcount', 'Last status']],
    body: coaches.map((c) => [c.name, c.staff.lead, c.staff.alt, c.staff.assistant,
      `${c.stops.filter((s) => s.done).length} of ${c.stops.length}`, String(c.headcount ?? 0), c.status + (c.statusNote ? ` (${c.statusNote})` : '')])
  });
  if (broadcasts.length) {
    autoTable(doc, {
      headStyles: head, head: [['Sent', 'From', 'Message to all coaches', 'Seen by']],
      body: broadcasts.map((m) => [fmt(m.sentAt), m.senderName, m.text, String(Math.max(0, (m.readBy?.length || 1) - 1))])
    });
  }

  for (const c of coaches) {
    doc.addPage();
    banner(c.name, `Lead ${c.staff.lead || '—'} · Alt lead ${c.staff.alt || '—'} · Assistant ${c.staff.assistant || '—'}`);
    autoTable(doc, {
      startY: 30, headStyles: head, styles: { fontSize: 9 },
      head: [['Day', 'Time', 'Activity', 'Location', 'Done by', 'Done at', 'Note']],
      body: c.stops.map((s) => [s.day, s.time, s.activity, s.location, s.done?.byName || '', fmt(s.done?.at), s.doneNote || ''])
    });
    if (c.events.length) {
      autoTable(doc, {
        headStyles: head, styles: { fontSize: 9 },
        head: [['When', 'Who', 'What happened']],
        body: c.events.map((e) => [fmt(e.at), e.byName, e.text])
      });
    }
    if (c.manifest) autoTable(doc, { headStyles: head, head: [['Manifest / notes']], body: [[c.manifest]] });
    if (c.messages.length) {
      autoTable(doc, {
        headStyles: head, styles: { fontSize: 9 },
        head: [['Sent', 'From', 'Coach chat']],
        body: c.messages.map((m) => [fmt(m.sentAt), m.senderName, m.text])
      });
    }
  }

  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i).setFontSize(8).setTextColor(120).text(`Page ${i} of ${pages}`, pageW - 30, doc.internal.pageSize.getHeight() - 6);
  }
  doc.save(fileName(tour, 'pdf'));
}

export async function downloadCsv(t, staffList) {
  const { tour, coaches } = await gatherTour(t, staffList);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Tour', 'Coach', 'Lead', 'Alt lead', 'Assistant', 'Day', 'Time', 'Activity', 'Location', 'Done by', 'Done at', 'Note']];
  for (const c of coaches) {
    for (const s of c.stops) {
      rows.push([tour.name, c.name, c.staff.lead, c.staff.alt, c.staff.assistant, s.day, s.time, s.activity, s.location, s.done?.byName, s.done?.at?.toDate?.().toISOString(), s.doneNote]);
    }
  }
  download(new Blob([`\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`], { type: 'text/csv' }), fileName(tour, 'csv'));
}
