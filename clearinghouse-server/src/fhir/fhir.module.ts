import { Global, Module } from '@nestjs/common';
import { FhirMetadataController } from './fhir-metadata.controller';
import { FhirR4Service } from './fhir-r4.service';

@Global()
@Module({
  controllers: [FhirMetadataController],
  providers: [FhirR4Service],
  exports: [FhirR4Service],
})
export class FhirModule {}
