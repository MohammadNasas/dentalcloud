// This catalog is shared by the editor, client guards and profile-management API.
// The database independently enforces the same keys; client flags never authorize SQL.
const action = (key, ar, en, enabled = false, requires = []) => ({ key, ar, en, enabled, requires })
export const permissionGroups = [
  { id: 'patients', ar: 'ملفات المرضى', en: 'Patient files', items: [
    action('patients.view', 'عرض ملفات المرضى', 'View patients', true),
    action('patients.all', 'التعديل والماليات لجميع المرضى، وليس المسندين فقط', 'Work with all patients, beyond assigned patients', true, ['patients.view']),
    action('patients.create', 'إضافة مريض', 'Add patients', true, ['patients.view']),
    action('patients.edit', 'تعديل البيانات الأساسية', 'Edit patient details', true, ['patients.view']),
    action('patients.delete', 'حذف ملف المريض وسجلاته', 'Delete patients and their records', false, ['patients.view']),
    action('patients.assign', 'تغيير الطبيب المسؤول', 'Reassign patients', false, ['patients.view']),
    action('patients.export', 'تصدير ملف المريض', 'Export a patient file', true, ['patients.view']),
  ] },
  { id: 'clinical', ar: 'الحالة الطبية والعلاجات', en: 'Clinical records', items: [
    action('clinical.view', 'عرض التاريخ المرضي والفحوصات والتقويم واللثة', 'View history, examinations, orthodontics and perio', true, ['patients.view']),
    action('clinical.edit', 'تعديل الحالة الطبية والسجل السابق', 'Edit clinical history and examinations', true, ['clinical.view']),
    action('treatments.view', 'عرض مخطط الأسنان والعلاجات', 'View dental chart and treatments', true, ['patients.view']),
    action('treatments.create', 'إضافة علاج', 'Add treatments', true, ['treatments.view']),
    action('treatments.edit', 'تعديل العلاج وحالته', 'Edit treatments and status', true, ['treatments.view']),
    action('treatments.delete', 'حذف علاج', 'Delete treatments', false, ['treatments.view']),
    action('images.view', 'عرض الصور والأشعة وملفات DICOM', 'View images, X-rays and DICOM', true, ['patients.view']),
    action('images.manage', 'إضافة الصور والأشعة وتعديلها وحذفها', 'Add, edit and remove images', true, ['images.view']),
    action('consent.view', 'عرض الموافقات', 'View consent forms', true, ['patients.view']),
    action('consent.edit', 'تعديل الموافقات والتوقيع', 'Edit consent forms and signatures', true, ['consent.view']),
  ] },
  { id: 'payments', ar: 'حساب المريض', en: 'Patient finances', items: [
    action('payments.view', 'عرض الأسعار والمدفوعات والأرصدة', 'View prices, payments and balances', true, ['patients.view', 'treatments.view']),
    action('payments.create', 'تسجيل دفعة', 'Record payments', true, ['payments.view']),
    action('payments.delete', 'حذف دفعة', 'Delete payments', false, ['payments.view']),
    action('discounts.manage', 'تعديل الخصم الإداري والرصيد السابق', 'Edit discounts and opening balances', true, ['payments.view']),
  ] },
  { id: 'appointments', ar: 'المواعيد والمختبر', en: 'Appointments and lab', items: [
    action('appointments.view', 'عرض المواعيد', 'View appointments', true, ['patients.view']),
    action('appointments.create', 'إضافة موعد', 'Add appointments', true, ['appointments.view']),
    action('appointments.edit', 'تعديل الموعد وحالة الزيارة', 'Edit appointments and visit status', true, ['appointments.view']),
    action('appointments.delete', 'حذف موعد', 'Delete appointments', false, ['appointments.view']),
    action('lab.view', 'عرض طلبات المختبر', 'View lab orders', true, ['patients.view']),
    action('lab.create', 'إضافة طلب مختبر', 'Add lab orders', true, ['lab.view']),
    action('lab.edit', 'تعديل طلب المختبر', 'Edit lab orders', true, ['lab.view']),
    action('lab.delete', 'حذف طلب مختبر', 'Delete lab orders', false, ['lab.view']),
    action('labs.manage', 'إدارة دليل المختبرات', 'Manage the lab directory', false, ['lab.view']),
  ] },
  { id: 'finance', ar: 'إدارة العيادة والتقارير', en: 'Clinic finances and reports', items: [
    action('expenses.view', 'عرض مصاريف العيادة', 'View clinic expenses'),
    action('expenses.create', 'إضافة مصروف', 'Add expenses', false, ['expenses.view']),
    action('expenses.edit', 'تعديل مصروف', 'Edit expenses', false, ['expenses.view']),
    action('expenses.delete', 'حذف مصروف', 'Delete expenses', false, ['expenses.view']),
    action('finances.view', 'عرض إيرادات العيادة وملخصها المالي', 'View clinic revenue and financial overview', false, ['payments.view', 'expenses.view', 'patients.all']),
    action('reports.view', 'عرض التقارير', 'View reports', false, ['finances.view', 'treatments.view', 'appointments.view']),
    action('dashboard.view', 'عرض لوحة المعلومات', 'View dashboard', false, ['finances.view', 'treatments.view', 'appointments.view']),
  ] },
  { id: 'tools', ar: 'الولاء والتعليمات والإعدادات', en: 'Loyalty, instructions and settings', items: [
    action('instructions.view', 'عرض تعليمات المريض ومشاركتها', 'View and share patient instructions', true),
    action('instructions.manage', 'تعديل قوالب التعليمات', 'Edit instruction templates', false, ['instructions.view']),
    action('loyalty.view', 'عرض بطاقة الولاء', 'View loyalty cards', true, ['patients.view']),
    action('loyalty.manage', 'إلغاء رابط بطاقة الولاء وإنشاء رابط جديد', 'Replace private loyalty card links', true, ['loyalty.view']),
    action('loyalty.redeem', 'استخدام مكافأة الولاء', 'Redeem loyalty rewards', true, ['loyalty.view', 'appointments.view']),
    action('loyalty.settings', 'إعداد برنامج الولاء', 'Configure the loyalty program', false, ['loyalty.view']),
    action('reminders.manage', 'تعديل إعدادات تذكير المريض', 'Configure patient reminders', false, ['loyalty.view']),
    action('clinic.manage', 'تعديل اسم العيادة وعملتها وإعداداتها', 'Edit clinic details and settings'),
    action('prices.manage', 'تعديل قائمة الأسعار ومخطط التسعير', 'Edit prices and pricing planner'),
    action('data.import', 'استيراد ملفات المرضى', 'Import patient files', false, ['patients.create', 'clinical.edit', 'discounts.manage']),
    action('data.export', 'تصدير ملفات المرضى دفعة واحدة', 'Bulk export patient files', false, ['patients.export']),
    action('suggestions.create', 'إرسال اقتراح للدعم', 'Send suggestions to support'),
  ] },
]
export const permissionCatalog = permissionGroups.flatMap(g => g.items)
export const permissionKeys = permissionCatalog.map(p => p.key)
const byKey = Object.fromEntries(permissionCatalog.map(p => [p.key, p]))
export function defaultPermissions(role = 'doctor') {
  return Object.fromEntries(permissionCatalog.map(p => [p.key, p.key === 'patients.all' ? role === 'doctor' : p.enabled]))
}
export function validPermissionMap(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === permissionKeys.length
    && permissionKeys.every(key => typeof value[key] === 'boolean')
    && permissionKeys.every(key => !value[key] || byKey[key].requires.every(dep => value[dep])))
}
export function setPermission(value, key, enabled) {
  const result = { ...value }
  const enable = k => { result[k] = true; byKey[k]?.requires.forEach(enable) }
  if (!byKey[key]) return result
  if (enabled) enable(key)
  else {
    result[key] = false
    let changed
    do { changed = false; for (const p of permissionCatalog) if (result[p.key] && p.requires.some(dep => !result[dep])) { result[p.key] = false; changed = true } } while (changed)
  }
  return result
}
export function hasPermission(user, key) {
  if (!user) return false
  if (!user.staffProfile) return true
  if (!byKey[key]) return false
  // A server-supplied map is authoritative. Missing keys never grant access.
  const map = user.permissions || defaultPermissions(user.role)
  return map[key] === true && byKey[key].requires.every(dep => hasPermission({ ...user, permissions: map }, dep))
}
export function patientInScope(user, patient) {
  return !user?.staffProfile || hasPermission(user, 'patients.all') || (patient?.assignedDoctorId || patient?.createdBy) === user.id
}
export const tablePermissions = { patients: 'patients', toothRecords: 'treatments', tooth_records: 'treatments', appointments: 'appointments', payments: 'payments', lab_orders: 'lab', expenses: 'expenses', clinic_expenses: 'expenses', suggestions: 'suggestions' }
export function routeAllowed(user, pathname) {
  if (!user?.staffProfile) return true
  if (/^\/patients(?:\/[^/]+)?$/.test(pathname)) return hasPermission(user, 'patients.view')
  const routes = { '/': 'dashboard.view', '/appointments': 'appointments.view', '/payments': 'finances.view', '/reports': 'reports.view', '/clinic-finances': 'expenses.view', '/instructions': 'instructions.view', '/lab': 'lab.view' }
  if (routes[pathname]) return hasPermission(user, routes[pathname])
  return ['/download', '/settings', '/login', '/profiles'].includes(pathname)
}
export const profileHome = user => ['/patients', '/appointments', '/instructions', '/lab', '/settings'].find(path => routeAllowed(user, path)) || '/settings'
export const clinicalFields = ['complaint', 'history', 'exam', 'orthodontics', 'perio', 'plaque', 'importedHistory']
export function patientFieldPermission(key) {
  if (clinicalFields.includes(key)) return 'clinical.edit'
  if (key === 'photos') return 'images.manage'
  if (key === 'consent') return 'consent.edit'
  if (['openingBalance', 'administrationDiscount'].includes(key)) return 'discounts.manage'
  return 'patients.edit'
}
export const patientEditableFields = ['fileNo','name','nameAr','phone','gender','dob','age','occupation','address',...clinicalFields,'photos','consent','openingBalance','administrationDiscount','importSource']
export const sameValue = (a,b) => JSON.stringify(a) === JSON.stringify(b)
export function meaningfulValue(value) {
  if (value == null || value === '') return false
  if (typeof value === 'object') return Object.values(value).some(meaningfulValue)
  return true
}
export function mutationAllowed(user, table, value, previous, patient) {
  if (!user?.staffProfile) return true
  const domain = tablePermissions[table]
  if (!domain) return false
  if (table === 'patients') {
    if (!previous && !hasPermission(user, 'patients.create')) return false
    if (previous && !patientInScope(user, previous)) return false
    return patientEditableFields.every(k => !Object.hasOwn(value,k) || sameValue(value[k],previous?.[k])
      || (!previous && (!meaningfulValue(value[k]) || ['fileNo','name','nameAr','phone','gender','dob','age','occupation','address'].includes(k)))
      || hasPermission(user,k === 'importSource' ? 'data.import' : patientFieldPermission(k)))
  }
  return hasPermission(user, `${domain}.${previous ? 'edit' : 'create'}`)
    && (!['treatments','payments','lab'].includes(domain) || patientInScope(user,patient))
}
export function clinicPatchPermission(key, setting) {
  if (key === 'settings' && setting === 'pricingPlans') return 'prices.manage'
  if (['name','nameAr','settings'].includes(key)) return 'clinic.manage'
  if (['prices','pricingPlanner'].includes(key)) return 'prices.manage'
  if (['customInstructions','customSheets'].includes(key)) return 'instructions.manage'
  if (key === 'labs') return 'labs.manage'
  return null
}
