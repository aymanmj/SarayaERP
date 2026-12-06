import http from 'k6/http';
import { check, sleep } from 'k6';

// Global variables for configuration
const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const FHIR_URL = __ENV.FHIR_URL || `${BASE_URL}/api/fhir`;
const ACCESS_TOKEN = __ENV.ACCESS_TOKEN || '';

export const options = {
  stages: [
    { duration: '30s', target: 25 },
    { duration: '1m', target: 50 },
    { duration: '30s', target: 100 },
    { duration: '1m', target: 100 },
    { duration: '30s', target: 0 },
  ],
  thresholds: {
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.01'],
  },
};

export default function () {
  const baseHeaders = { 'Content-Type': 'application/json' };
  if (ACCESS_TOKEN) {
    baseHeaders.Authorization = `Bearer ${ACCESS_TOKEN}`;
  }

  // 1. Readiness probe
  const resHealth = http.get(`${BASE_URL}/api/health/ready`, {
    headers: baseHeaders,
  });
  check(resHealth, {
    'Health ready is 200': (r) => r.status === 200,
    'Health time < 300ms': (r) => r.timings.duration < 300,
  });

  // 2. Public SMART & FHIR Capability Discovery
  const resSmart = http.get(`${FHIR_URL}/.well-known/smart-configuration`, {
    headers: baseHeaders,
  });
  check(resSmart, {
    'SMART discovery is 200': (r) => r.status === 200,
    'SMART discovery time < 300ms': (r) => r.timings.duration < 300,
  });

  const resMeta = http.get(`${FHIR_URL}/metadata`, { headers: baseHeaders });
  check(resMeta, {
    'FHIR metadata is 200': (r) => r.status === 200,
    'FHIR metadata time < 350ms': (r) => r.timings.duration < 350,
  });

  // 3. Authenticated clinical/shift endpoints when ACCESS_TOKEN is provided
  if (ACCESS_TOKEN) {
    const resPatients = http.get(`${BASE_URL}/api/patients`, {
      headers: baseHeaders,
    });
    check(resPatients, {
      'Patients list is 200': (r) => r.status === 200,
      'Patients time < 400ms': (r) => r.timings.duration < 400,
    });

    const resEncounters = http.get(`${BASE_URL}/api/encounters`, {
      headers: baseHeaders,
    });
    check(resEncounters, {
      'Encounters list is 200': (r) => r.status === 200,
      'Encounters time < 400ms': (r) => r.timings.duration < 400,
    });
  }

  sleep(1);
}
