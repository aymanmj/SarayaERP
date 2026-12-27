import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { FhirR4Service } from './fhir-r4.service';
import { NCHIC_IG_VERSION } from './libya-national-profiles';

@Controller('fhir')
export class FhirMetadataController {
  constructor(private readonly fhir: FhirR4Service) {}

  @Get('metadata')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  getCapabilityStatement() {
    return this.fhir.buildCapabilityStatement(process.env.CLEARINGHOUSE_PUBLIC_ORIGIN);
  }

  @Get('ig')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  getImplementationGuide() {
    return this.fhir.getImplementationGuide(process.env.CLEARINGHOUSE_PUBLIC_ORIGIN);
  }

  @Get('profiles')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  listProfiles() {
    const profiles = this.fhir.listProfiles();
    return {
      resourceType: 'Bundle',
      id: 'libya-nchic-profiles',
      type: 'collection',
      total: profiles.length,
      entry: profiles.map((resource) => ({
        fullUrl: resource.url,
        resource,
      })),
    };
  }

  @Get('profiles/:id')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  getProfile(@Param('id') id: string) {
    const profile = this.fhir.getProfileById(id);
    if (!profile) {
      throw new NotFoundException(`FHIR profile "${id}" not found`);
    }
    return profile;
  }

  @Get('codesystems')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  listCodeSystems() {
    const codeSystems = this.fhir.listCodeSystems();
    return {
      resourceType: 'Bundle',
      id: 'libya-nchic-codesystems',
      type: 'collection',
      total: codeSystems.length,
      entry: codeSystems.map((resource) => ({
        fullUrl: resource.url,
        resource,
      })),
    };
  }

  @Get('codesystems/:id')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  getCodeSystem(@Param('id') id: string) {
    const cs = this.fhir.getCodeSystemById(id);
    if (!cs) {
      throw new NotFoundException(`FHIR CodeSystem "${id}" not found`);
    }
    return cs;
  }

  @Get('examples')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  listExamples() {
    return {
      igVersion: NCHIC_IG_VERSION,
      examples: this.fhir.listExamples().map((ex) => ({
        name: ex.name,
        resourceType: ex.resourceType,
        profileId: ex.profileId,
        expectedValid: ex.expectedValid,
        expectedErrorCodes: ex.expectedErrorCodes,
        descriptionAr: ex.descriptionAr,
      })),
    };
  }

  @Get('examples/:name')
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  getExample(@Param('name') name: string) {
    const ex = this.fhir.getExampleByName(name);
    if (!ex) {
      throw new NotFoundException(`FHIR canonical example "${name}" not found`);
    }
    return ex.resource;
  }

  @Post('\\$validate')
  @HttpCode(200)
  @Header('Content-Type', 'application/fhir+json')
  @Header('X-NCHIC-IG-Version', NCHIC_IG_VERSION)
  validateResource(@Body() body: unknown) {
    return this.fhir.validateResource(body);
  }
}
