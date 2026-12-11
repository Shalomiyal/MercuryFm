import { getAdminClient, verifyUser } from '../lib/serverSupabase.js'
import { generateTemporaryPassword } from '../lib/passwords.js'
import { issueCode, isValidEmail, normalizeEmail } from '../lib/emailVerification.js'
import { writeAuditLog } from '../lib/audit.js'
import { requirePageAccess } from '../lib/pageAccess.js'
import { isEmailCodeVerificationEnabled } from '../lib/featureFlags.js'

function json(response, status, body) {
  response.setHeader('Content-Type', 'application/json')
  response.status(status).send(body)
}

function isUuid(value) {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  )
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    return json(response, 405, { error: 'Method not allowed' })
  }
  const pageCaller = await requirePageAccess(request, response, 'staff-users')
  if (!pageCaller) return

  const { client: serverClient, error: configError } = getAdminClient()
  if (configError) {
    return json(response, 500, { error: 'Supabase server configuration is missing' })
  }
  const { userId: callerId, error: authError } = await verifyUser(request)
  if (authError) return json(response, authError.status, { error: authError.message })
  const { data: callerProfile, error: callerProfileError } = await serverClient
    .from('profiles')
    .select('role, org_id')
    .eq('id', callerId)
    .maybeSingle()
  if (callerProfileError || !['org_admin', 'admin'].includes(callerProfile?.role)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const { fullName, email, role, roleId, phone, nic, temporaryPassword } = request.body || {}
  const normalizedEmail = normalizeEmail(email)
  const normalizedNic = nic ? String(nic).trim().toUpperCase() : null
  if (normalizedNic && !/^(?:\d{9}[VX]|\d{12})$/.test(normalizedNic)) {
    return json(response, 400, {
      error: 'NIC must be 9 digits followed by V/X, or 12 digits',
    })
  }
  if (!fullName?.trim() || !isValidEmail(normalizedEmail)) {
    return json(response, 400, {
      error: 'Full name and a valid email address are required',
    })
  }
  if (!callerProfile.org_id) {
    return json(response, 403, { error: 'Organization admin has no organization' })
  }
  if (temporaryPassword !== undefined && temporaryPassword !== '' &&
      (typeof temporaryPassword !== 'string' || temporaryPassword.length < 8)) {
    return json(response, 400, { error: 'Temporary password must be at least 8 characters' })
  }

  const { data: organization, error: organizationError } = await serverClient
    .from('organizations')
    .select('schema_name')
    .eq('id', callerProfile.org_id)
    .maybeSingle()
  if (organizationError || !organization?.schema_name) {
    console.error('create-user organization lookup failed', organizationError)
    return json(response, 400, { error: 'Organization schema not found' })
  }

  let effectiveRole = ['admin', 'cleaner'].includes(role) ? role : null
  let selectedRoleId = null
  if (roleId) {
    if (!isUuid(roleId)) {
      return json(response, 400, { error: 'Invalid role selection' })
    }
    let roleRow = null
    let roleError = null
    const rpcResult = await serverClient.rpc('get_tenant_role', {
      p_org_id: callerProfile.org_id,
      p_role_id: roleId,
    })
    if (!rpcResult.error) {
      roleRow = Array.isArray(rpcResult.data) ? rpcResult.data[0] : rpcResult.data
    } else {
      const directResult = await serverClient
        .schema(organization.schema_name)
        .from('roles')
        .select('id, slug, base_role')
        .eq('id', roleId)
        .maybeSingle()
      roleRow = directResult.data
      roleError = directResult.error
    }
    if (roleError || !roleRow || roleRow.slug === 'org_admin') {
      return json(response, 400, { error: 'Selected role does not belong to this organization' })
    }
    selectedRoleId = roleRow.id
    effectiveRole = roleRow.base_role
  }

  if (!effectiveRole || !['admin', 'cleaner'].includes(effectiveRole)) {
    return json(response, 400, { error: 'A valid role is required' })
  }

  const tempPassword =
    typeof temporaryPassword === 'string' && temporaryPassword.length >= 8
      ? temporaryPassword
      : generateTemporaryPassword()

  const { data: authData, error: createError } =
    await serverClient.auth.admin.createUser({
      email: normalizedEmail,
      password: tempPassword,
      email_confirm: true,
      user_metadata: { full_name: String(fullName).trim() },
    })
  if (createError) {
    console.error('create-user auth create failed', createError)
    return json(response, 400, {
      error: 'Could not create the account. Check the email address and try again.',
    })
  }

  const authUserId = authData.user.id
  const rollback = async (message) => {
    await serverClient.auth.admin.deleteUser(authUserId).catch(() => {})
    return json(response, 400, { error: message })
  }

  const verificationEnabled = isEmailCodeVerificationEnabled()
  const { error: profileError } = await serverClient
    .from('profiles')
    .insert({
      id: authUserId,
      role: effectiveRole,
      org_id: callerProfile.org_id,
      email_verified: !verificationEnabled,
      full_name: null,
      nic: null,
      must_change_password: true,
    })
  if (profileError) return rollback('User profile creation failed')

  const { error: tenantUserError } = await serverClient.rpc('insert_tenant_user', {
    p_org_id: callerProfile.org_id,
    p_id: authUserId,
    p_full_name: String(fullName).trim(),
    p_nic: normalizedNic,
    p_phone: String(phone || '').trim() || null,
    p_role: effectiveRole,
    p_must_change_password: true,
  })
  if (tenantUserError) return rollback('Organization user creation failed')

  if (selectedRoleId) {
    const { error: roleAssignError } = await serverClient.rpc('set_tenant_user_role_id', {
      p_org_id: callerProfile.org_id,
      p_user_id: authUserId,
      p_role_id: selectedRoleId,
    })
    if (roleAssignError) return rollback('Organization role assignment failed')
  }

  let verificationDelivered = false
  if (verificationEnabled) {
    try {
      const codeResult = await issueCode({
        email: normalizedEmail,
        fullName: String(fullName).trim(),
        userId: authUserId,
      })
      verificationDelivered = Boolean(codeResult.delivered)
    } catch (error) {
      console.warn('create-user verification email failed:', error?.message || error)
    }
  }

  await writeAuditLog({
    actorId: callerId,
    action: 'user_created',
    orgId: callerProfile.org_id,
    targetUserId: authUserId,
    metadata: { role: effectiveRole, roleId: selectedRoleId },
  })

  return json(response, 201, { id: authUserId, tempPassword, verificationDelivered })
}
