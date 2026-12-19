import Link from 'next/link';

export interface LegalSection {
  title: string;
  body: string[];
}

/** Static legal page. Text is Greek; it is a DRAFT that a lawyer must review before launch. */
export function LegalPage({ title, updated, sections }: { title: string; updated: string; sections: LegalSection[] }) {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <Link href="/" className="text-sm text-brand-700 hover:underline">
        ← AgroOS
      </Link>
      <h1 className="mt-4 text-2xl font-semibold">{title}</h1>
      <p className="mt-1 text-sm text-stone-500">Τελευταία ενημέρωση: {updated}</p>
      <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
        Προσχέδιο. Το κείμενο πρέπει να ελεγχθεί από δικηγόρο και να συμπληρωθούν τα στοιχεία της εταιρείας πριν από τη
        δημόσια λειτουργία.
      </div>
      {sections.map((s) => (
        <section key={s.title} className="mt-6">
          <h2 className="text-lg font-medium">{s.title}</h2>
          {s.body.map((p) => (
            <p key={p} className="mt-2 leading-relaxed text-stone-800">
              {p}
            </p>
          ))}
        </section>
      ))}
    </main>
  );
}
