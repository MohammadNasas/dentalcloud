import { useId, useState } from 'react'
import { Pencil, Plus, Save } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import { useStore } from '../../context/StoreContext'
import { useSaveAction } from '../../lib/useSaveAction'
import { recordName } from '../../lib/treatments'

export default function TreatmentNote({ record }) {
  const { t, lang } = useI18n()
  const { updateToothRecord, patientReadOnly, readOnly, allowed } = useStore()
  const editable = !patientReadOnly && !readOnly && allowed('treatments.edit')
  const [editing, setEditing] = useState(false)
  const [notes, setNotes] = useState('')
  const [failed, setFailed] = useState(false)
  const { saving, runSave } = useSaveAction()
  const errorId = useId()
  const label = lang === 'ar' ? 'ملاحظة العلاج' : 'Treatment note'
  const action = record.notes
    ? (lang === 'ar' ? 'تعديل الملاحظة' : 'Edit note')
    : (lang === 'ar' ? 'إضافة ملاحظة' : 'Add note')

  function start() {
    setNotes(record.notes || '')
    setFailed(false)
    setEditing(true)
  }

  function save() {
    if (!editable) return
    return runSave(async () => {
      setFailed(false)
      try {
        // Patch only this record's note; never copy stale price/date/status fields.
        const saved = await updateToothRecord(record.id, { notes })
        if (saved?.id === record.id && (saved.notes || '') === notes) setEditing(false)
        else setFailed(true)
      } catch {
        setFailed(true)
      }
    })
  }

  if (editing && editable) return (
    <div className="mt-2 min-w-48 max-w-md space-y-2">
      <label className="block text-xs font-semibold text-ink-600">
        {label}
        <textarea autoFocus rows={3} className="input mt-1 resize-y text-sm" value={notes}
          aria-label={`${label}: ${recordName(record, lang)}`} aria-describedby={failed ? errorId : undefined}
          disabled={saving} onChange={e => setNotes(e.target.value)} />
      </label>
      {failed && <p id={errorId} role="alert" className="text-xs leading-5 text-rose-600">
        {lang === 'ar' ? 'لم يتم تأكيد حفظ الملاحظة. النص ما زال هنا؛ أعد المحاولة.' : 'The note was not confirmed saved. Your text is still here; please retry.'}
      </p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} disabled={saving} className="btn-primary !px-3 !py-1.5 text-xs">
          <Save size={13} />{saving ? (lang === 'ar' ? 'جارٍ الحفظ…' : 'Saving…') : t('common.save')}
        </button>
        <button type="button" onClick={() => setEditing(false)} disabled={saving} className="btn-ghost !px-3 !py-1.5 text-xs">
          {t('common.cancel')}
        </button>
      </div>
    </div>
  )

  if (!record.notes && !editable) return null
  const Icon = record.notes ? Pencil : Plus
  return (
    <div className="mt-1 max-w-md">
      {record.notes && <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink-600 [overflow-wrap:anywhere]">{record.notes}</p>}
      {editable && <button type="button" onClick={start} aria-label={`${action}: ${recordName(record, lang)}`}
        className="mt-1 inline-flex items-center gap-1 rounded px-1 py-1 text-xs text-ink-400 hover:bg-brand-50 hover:text-brand-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
        <Icon size={12} />{action}
      </button>}
    </div>
  )
}
