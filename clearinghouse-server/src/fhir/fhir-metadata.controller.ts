import { Controller, Get, Header, Req } from '@nestjs/common';
import type { Request } from 'express';
import { FhirR4Service } from './fhir-r4.service';

@Controller('fhir')
export class FhirMetadataController {
  constructor(private readonly fhir: FhirR4Service) {}

  @Get('metadata')
  @Header('Content-Type', 'application/fhir+json')
  getCapabilityStatement(@Req() req: Request) {
    const proto = req.protocol || 'https';
    const host = req.get('host') || 'clearinghouse.alsarayatech.ly';
    return this.fhir.buildCapabilityStatement(`${proto}://${host}`);
  }
}
