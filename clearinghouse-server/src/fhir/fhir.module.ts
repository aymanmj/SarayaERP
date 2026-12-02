import { Global, Module } from '@nestjs/common';
import { FhirR4Service } from './fhir-r4.service';

@Global()
@Module({
  providers: [FhirR4Service],
  exports: [FhirR4Service],
})
export class FhirModule {}
