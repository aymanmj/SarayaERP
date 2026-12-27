import type { INestApplication } from '@nestjs/common';
import { json, type RequestHandler } from 'express';

export function configureCommunicationBody(app: INestApplication) {
  // Five 2 MiB files need ~13.34 MiB after base64 encoding.
  // Nest detects its global JSON parser by middleware name. Keep the scoped
  // handler distinct so all other routes retain their default parser.
  const parse = json({ limit: '14mb' });
  const parseAttachments: RequestHandler = (req, res, next) => parse(req, res, next);
  app.use(/^\/api\/v1\/provider\/communications\/\d+\/respond\/?$/, parseAttachments);

  // Allow standard HL7 FHIR media type (`application/fhir+json`) on FHIR endpoints
  const parseFhir = json({
    limit: '2mb',
    type: ['application/fhir+json', 'application/json'],
  });
  const parseFhirPayload: RequestHandler = (req, res, next) =>
    parseFhir(req, res, next);
  app.use(/^\/api\/v1\/fhir\/\$validate\/?$/, parseFhirPayload);
}
