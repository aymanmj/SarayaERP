// Run inside saraya_demo_backend. One OAuth grant is recorded by NCHIC.
// No redirects, patient data, financial calls or credentials in the output.
const { readFileSync } = require('node:fs');
const { X509Certificate, createPrivateKey } = require('node:crypto');
const { Agent } = require('undici');

const demo = 'https://nchic-partner.demo.internal:8443/api/v1';
let step = 'configuration';

function required(name) {
  const value = process.env['CLEARINGHOUSE_' + name]?.trim();
  if (!value) throw new Error();
  return value;
}

async function verify() {
  if (required('BASE_URL').replace(/\/+$/, '') !== demo) throw new Error();
  const clientId = required('CLIENT_ID');
  const secret = required('CLIENT_SECRET');
  required('HMAC_SECRET');
  step = 'client certificate';
  const cert = readFileSync(required('MTLS_CERT_FILE'));
  const key = readFileSync(required('MTLS_KEY_FILE'));
  const ca = readFileSync(required('MTLS_CA_FILE'));
  const x509 = new X509Certificate(cert);
  const days = Math.floor((Date.parse(x509.validTo) - Date.now()) / 86400000);
  if (Date.parse(x509.validFrom) > Date.now() || days < 0 ||
      !x509.checkPrivateKey(createPrivateKey(key))) throw new Error();
  console.log('PASS client key pair, remaining days', days);

  const dispatcher = new Agent({ connect: { cert, key, ca, rejectUnauthorized: true } });
  async function request(path, options) {
    step = path;
    const res = await fetch(demo + path, {
      ...options, dispatcher, redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) {
      console.error('HTTP', res.status);
      await res.body?.cancel();
      throw new Error();
    }
    return res.json();
  }

  try {
    const health = await request('/health');
    if (health.service !== 'saraya-national-clearinghouse' || health.status !== 'ok') throw new Error();
    console.log('PASS NCHIC health via partner TLS');
    const fhir = await request('/fhir/metadata');
    if (fhir.resourceType !== 'CapabilityStatement' || fhir.fhirVersion !== '4.0.1') throw new Error();
    console.log('PASS FHIR R4 metadata');
    const grant = await request('/oauth/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret }),
    });
    if (grant.token_type !== 'Bearer' || !grant.access_token ||
        grant.actorType !== 'PROVIDER' || !grant.providerOrgId) throw new Error();
    const me = await request('/auth/me', {
      headers: { Authorization: 'Bearer ' + grant.access_token },
    });
    if (me.authKind !== 'OAUTH_CLIENT' || me.actorType !== 'PROVIDER' ||
        me.clientId !== clientId || me.providerOrgId !== grant.providerOrgId) throw new Error();
    console.log('PASS OAuth2 provider identity');
  } finally {
    await dispatcher.close();
  }
}

verify().catch((error) => {
  console.error('FAIL', step, error.cause?.code || error.code || error.name);
  process.exitCode = 1;
});
