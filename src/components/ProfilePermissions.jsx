import { useState } from 'react'
import { Search, ShieldCheck, RotateCcw } from 'lucide-react'
import { Modal } from './ui'
import { permissionGroups, permissionCatalog, defaultPermissions, setPermission } from '../../shared/profilePermissions.js'

export default function ProfilePermissions({ profile, ar, busy, error, onClose, onSave }) {
  const [permissions, setPermissions] = useState(() => profile.permissions || defaultPermissions(profile.role))
  const [query, setQuery] = useState('')
  const L = (a, e) => ar ? a : e
  const count = permissionCatalog.filter(p => permissions[p.key]).length
  const groups = permissionGroups.map(g => ({ ...g, items: g.items.filter(p => `${g.ar} ${g.en} ${p.ar} ${p.en}`.toLowerCase().includes(query.trim().toLowerCase())) })).filter(g => g.items.length)
  function preset(kind) {
    let map = Object.fromEntries(permissionCatalog.map(p => [p.key, false]))
    if (kind === 'default') map = defaultPermissions(profile.role)
    if (kind === 'all') map = Object.fromEntries(permissionCatalog.map(p => [p.key, true]))
    if (kind === 'view') for (const p of permissionCatalog.filter(p => p.key.endsWith('.view'))) map = setPermission(map, p.key, true)
    setPermissions(map)
  }
  return <Modal open onClose={() => { if (!busy) onClose() }} title={L(`صلاحيات ${profile.name}`, `Permissions for ${profile.name}`)} size="lg">
    <form onSubmit={e => { e.preventDefault(); if (!busy) onSave(permissions) }} className="flex h-[min(760px,calc(100dvh-180px))] flex-col gap-4">
      <div className="shrink-0 rounded-xl bg-brand-50 p-3 text-sm leading-6 text-brand-900">
        <p className="flex items-center gap-2 font-bold"><ShieldCheck size={18}/>{L('أنت تحدد ما يستطيع هذا البروفايل رؤيته وتنفيذه.', 'Choose what this profile can view and do.')}</p>
        <p className="mt-1 text-xs">{L('إدارة البروفايلات وكلمات المرور والاشتراك تبقى لصاحب العيادة فقط.', 'Profiles, passwords and billing remain owner-only.')}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {[['default', L('الافتراضي', 'Default')], ['view', L('عرض فقط', 'View only')], ['all', L('كل الصلاحيات المتاحة', 'All available permissions')], ['none', L('إلغاء الكل', 'Clear all')]].map(([id, label]) => <button type="button" disabled={busy} className="btn-outline !px-3 !py-2 text-xs" key={id} onClick={() => preset(id)}>{id === 'default' && <RotateCcw size={13}/>} {label}</button>)}
        <span className="ms-auto text-xs text-ink-500" role="status">{L(`${count} من ${permissionCatalog.length} مفعّلة`, `${count} of ${permissionCatalog.length} enabled`)}</span>
      </div>
      <label className="relative block shrink-0"><span className="sr-only">{L('البحث عن صلاحية', 'Search permissions')}</span><Search className="pointer-events-none absolute start-3 top-3 text-ink-400" size={17}/><input className="input !ps-10" value={query} onChange={e => setQuery(e.target.value)} placeholder={L('ابحث عن ميزة أو صلاحية…', 'Search features or permissions…')}/></label>
      <p className="shrink-0 text-xs leading-5 text-ink-500">{L('العمليات تفعّل صلاحيات العرض اللازمة لها. حذف المريض يشمل سجلاته المرتبطة.', 'Actions enable the views they need. Deleting a patient includes related records.')}</p>
      <fieldset disabled={busy} className="min-h-0 flex-1 space-y-4 overflow-y-auto rounded-xl pe-1">
        {groups.map(group => <section key={group.id} className="overflow-hidden rounded-xl border border-ink-100">
          <h3 className="bg-ink-50 px-4 py-3 text-sm font-bold text-ink-800">{ar ? group.ar : group.en}</h3>
          <div className="divide-y divide-ink-50">{group.items.map(p => <label key={p.key} className="flex cursor-pointer items-center justify-between gap-4 px-4 py-3 text-sm hover:bg-brand-50/40">
            <span className={p.key.endsWith('.delete') ? 'text-rose-700' : 'text-ink-700'}>{ar ? p.ar : p.en}</span>
            <input type="checkbox" className="h-5 w-5 shrink-0 accent-teal-600" data-permission={p.key} checked={Boolean(permissions[p.key])} onChange={e => setPermissions(old => setPermission(old, p.key, e.target.checked))}/>
          </label>)}</div>
        </section>)}
        {!groups.length && <p className="py-5 text-center text-sm text-ink-400">{L('لا توجد صلاحيات مطابقة.', 'No matching permissions.')}</p>}
      </fieldset>
      {error && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      <div className="flex shrink-0 justify-end gap-2 border-t border-ink-100 bg-white pt-3">
        <button type="button" disabled={busy} className="btn-outline" onClick={onClose}>{L('إلغاء', 'Cancel')}</button>
        <button disabled={busy} className="btn-primary">{busy ? L('جارٍ حفظ الصلاحيات…', 'Saving permissions…') : L('حفظ الصلاحيات', 'Save permissions')}</button>
      </div>
    </form>
  </Modal>
}
