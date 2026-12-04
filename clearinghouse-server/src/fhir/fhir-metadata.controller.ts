import { Controller, Get, Header } from '@nestjs/common';
import { FhirR4Service } from './fhir-r4.service';

@Controller('fhir')
export class FhirMetadataController {
  constructor(private readonly fhir: FhirR4Service) {}

  @Get('metadata')
  @Header('Content-Type', 'application/fhir+json')
  getCapabilityStatement() {
    return this.fhir.buildCapabilityStatement(process.env.CLEARINGHOUSE_PUBLIC_ORIGIN);
  }
}
