import {
  Controller,
  Get,
  Post,
  Param,
  ParseIntPipe,
  Query,
  Req,
  Res,
  Body,
  UseGuards,
  ForbiddenException,
} from '@nestjs/common';
import { FhirService } from './fhir.service';
import type { Request, Response } from 'express';
import { FhirAuthService } from './fhir.auth.service';
import { FhirAuthGuard, FhirScope } from './fhir.auth.guard';
import type { SmartContext } from './fhir.auth.guard';
import { PatientAuthGuard } from '../../patient-portal/auth/patient-auth.guard';
import { CurrentPatient } from '../../patient-portal/auth/current-patient.decorator';
import type { PatientJwtPayload } from '../../patient-portal/interfaces/patient-context.interface';
import { SensitiveThrottle } from '../../common/security/sensitive-throttle';
import { RequireFeature } from '../../licensing/license.decorator';
import { SystemFeature } from '../../licensing/enums/system-features.enum';

/**
 * Enterprise FHIR R4 Controller
 *
 * All clinical endpoints enforce SMART patient context isolation:
 * - If the token has a `patient` claim, all queries are restricted to that patient.
 * - Direct reads (GET /Patient/:id) verify the ID matches the token's patient context.
 * - System-level tokens (no patient claim) can access all resources.
 *
 * Scope enforcement is handled by @FhirScope() + FhirAuthGuard.
 * Patient isolation is handled by extracting smartContext and passing to service layer.
 */
@RequireFeature(SystemFeature.FHIR_INTEGRATION)
@Controller('fhir')
export class FhirController {
  constructor(
    private fhirService: FhirService,
    private fhirAuthService: FhirAuthService,
  ) {}

  private getBaseUrl(req: Request) {
    const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0].trim();
    const forwardedHost = req.get('x-forwarded-host')?.split(',')[0].trim();
    const protocol = forwardedProto || req.protocol;
    const host = forwardedHost || req.get('host');
    return `${protocol}://${host}/api/fhir`;
  }

  /**
   * Extract the patient context from the SMART token.
   * Returns the patient ID as a number, or undefined for system-level access.
   */
  private getPatientContext(req: Request): number | undefined {
    const ctx = (req as Request & { smartContext?: SmartContext }).smartContext;
    if (!ctx || !ctx.patient) return undefined;
    const id = parseInt(ctx.patient);
    return isNaN(id) ? undefined : id;
  }

  /**
   * Enforce that a direct resource read matches the patient context.
   * Throws ForbiddenException if the token's patient context doesn't match.
   */
  private enforcePatientAccess(req: Request, resourcePatientId: number) {
    const patientContext = this.getPatientContext(req);
    if (patientContext !== undefined && patientContext !== resourcePatientId) {
      throw new ForbiddenException(
        `Access denied. Your token is scoped to Patient/${patientContext} ` +
          `but you attempted to access data for Patient/${resourcePatientId}. ` +
          `SMART on FHIR patient isolation prohibits cross-patient access.`,
      );
    }
  }

  // ==========================================
  // Capability Statement (Public)
  // ==========================================
  @Get('metadata')
  getCapabilityStatement() {
    return this.fhirService.getCapabilityStatement();
  }

  // ==========================================
  // SMART Well-Known Configuration (Public)
  // ==========================================
  @Get('.well-known/smart-configuration')
  getSmartConfiguration(@Req() req: Request) {
    const base = this.getBaseUrl(req);
    return {
      authorization_endpoint: `${base}/oauth/consent`,
      token_endpoint: `${base}/oauth/token`,
      token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
      grant_types_supported: [
        'client_credentials',
        'authorization_code',
        'refresh_token',
      ],
      code_challenge_methods_supported: ['S256'],
      scopes_supported: [
        'patient/*.read',
        'patient/Observation.write',
        'offline_access',
        'user/*.read',
        'system/*.read',
        'launch/patient',
      ],
      capabilities: [
        'launch-standalone',
        'client-public',
        'client-confidential-symmetric',
        'context-standalone-patient',
        'permission-patient',
        'permission-offline',
        'permission-user',
      ],
    };
  }

  // ==========================================
  // SMART on FHIR OAuth2
  // ==========================================
  @Get('oauth/authorize')
  async authorize(
    @Query('response_type') responseType: string,
    @Query('client_id') clientId: string,
    @Query('scope') scope: string,
    @Query('redirect_uri') redirectUri: string,
    @Query('state') state: string,
    @Query('aud') aud: string,
    @Query('launch') launchPatient: string,
    @Res() res: Response,
  ) {
    const auth = await this.fhirAuthService.authorize(
      clientId,
      scope,
      redirectUri,
      launchPatient,
    );
    return res.redirect(`${redirectUri}?code=${auth.code}&state=${state}`);
  }

  @Post('oauth/consent')
  @UseGuards(PatientAuthGuard)
  @SensitiveThrottle(10)
  async consentAuthorize(
    @CurrentPatient() patient: PatientJwtPayload,
    @Body('client_id') clientId: string,
    @Body('redirect_uri') redirectUri: string,
    @Body('scope') scope: string,
    @Body('code_challenge') codeChallenge: string,
    @Body('code_challenge_method') codeChallengeMethod: string,
    @Body('state') state?: string,
  ) {
    return this.fhirAuthService.createPatientConsentAuthorization({
      clientId,
      redirectUri,
      scope,
      state,
      codeChallenge,
      codeChallengeMethod,
      patientId: patient.sub,
      hospitalId: patient.hospitalId,
    });
  }

  @Post('oauth/token')
  @SensitiveThrottle(20)
  async token(
    @Body('grant_type') grantType: string,
    @Body('client_id') clientId: string,
    @Body('client_secret') clientSecret: string,
    @Body('scope') scope: string,
    @Body('code') code: string,
    @Body('patient') patient: string,
    @Body('redirect_uri') redirectUri?: string,
    @Body('code_verifier') codeVerifier?: string,
    @Body('refresh_token') refreshToken?: string,
  ) {
    return this.fhirAuthService.generateToken(
      grantType,
      clientId,
      clientSecret,
      scope,
      code,
      patient,
      {
        redirectUri,
        codeVerifier,
        refreshToken,
      },
    );
  }

  // ==========================================
  // PATIENT
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Patient.read')
  @Get('Patient')
  searchPatients(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchPatients(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Patient.read')
  @Get('Patient/:id')
  async getPatient(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    this.enforcePatientAccess(req, id);
    return this.fhirService.getPatient(id);
  }

  // ==========================================
  // BULK DATA EXPORT (Patient-Level)
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Patient.read')
  @Get('Patient/:id/\\$export')
  async patientExport(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    this.enforcePatientAccess(req, id);
    // As per FHIR Bulk Data Access specification, we return a 200 OK with NDJSON stream
    // for synchronous patient-level export in Phase 4 (Async 202 is mandatory for System-level).
    const ndjsonStream = await this.fhirService.exportPatientData(id);
    res.setHeader('Content-Type', 'application/fhir+ndjson');
    res.send(ndjsonStream);
  }

  // ==========================================
  // PRACTITIONER
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Practitioner.read')
  @Get('Practitioner')
  searchPractitioners(@Query() query: any, @Req() req: Request) {
    return this.fhirService.searchPractitioners(query, this.getBaseUrl(req));
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Practitioner.read')
  @Get('Practitioner/:id')
  getPractitioner(@Param('id', ParseIntPipe) id: number) {
    return this.fhirService.getPractitioner(id);
  }

  // ==========================================
  // ORGANIZATION
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Organization.read')
  @Get('Organization/:id')
  getOrganization(@Param('id', ParseIntPipe) id: number) {
    return this.fhirService.getOrganization(id);
  }

  // ==========================================
  // ENCOUNTER
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Encounter.read')
  @Get('Encounter')
  searchEncounters(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchEncounters(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Encounter.read')
  @Get('Encounter/:id')
  async getEncounter(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getEncounter(id, patientContext);
  }

  // ==========================================
  // OBSERVATION
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Observation.read')
  @Get('Observation')
  searchObservations(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchObservations(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Observation.read')
  @Get('Observation/:id')
  async getObservation(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getObservation(id, patientContext);
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Observation.write')
  @Post('Observation')
  async createObservation(@Body() body: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.createObservation(body, patientContext);
  }

  // ==========================================
  // CONDITION
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Condition.read')
  @Get('Condition')
  searchConditions(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchConditions(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Condition.read')
  @Get('Condition/:id')
  async getCondition(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getCondition(id, patientContext);
  }

  // ==========================================
  // ALLERGY INTOLERANCE
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/AllergyIntolerance.read')
  @Get('AllergyIntolerance')
  searchAllergies(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchAllergies(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/AllergyIntolerance.read')
  @Get('AllergyIntolerance/:id')
  async getAllergy(@Param('id', ParseIntPipe) id: number, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getAllergy(id, patientContext);
  }

  // ==========================================
  // MEDICATION REQUEST
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/MedicationRequest.read')
  @Get('MedicationRequest')
  searchMedicationRequests(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchMedicationRequests(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/MedicationRequest.read')
  @Get('MedicationRequest/:id')
  async getMedicationRequest(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getMedicationRequest(id, patientContext);
  }

  // ==========================================
  // PROCEDURE
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Procedure.read')
  @Get('Procedure')
  searchProcedures(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchProcedures(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Procedure.read')
  @Get('Procedure/:id')
  async getProcedure(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: Request,
  ) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getProcedure(id, patientContext);
  }

  // ==========================================
  // DOCUMENT REFERENCE
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/DocumentReference.read')
  @Get('DocumentReference')
  searchDocumentReferences(@Query() query: any, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.searchDocumentReferences(
      query,
      this.getBaseUrl(req),
      patientContext,
    );
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/DocumentReference.read')
  @Get('DocumentReference/:id')
  async getDocumentReference(@Param('id') id: string, @Req() req: Request) {
    const patientContext = this.getPatientContext(req);
    return this.fhirService.getDocumentReference(id, patientContext);
  }

  // ==========================================
  // SUBSCRIPTIONS
  // ==========================================
  @UseGuards(FhirAuthGuard)
  @FhirScope('system/Subscription.read')
  @Get('Subscription')
  async listSubscriptions(@Req() req: Request) {
    return await this.fhirService.listSubscriptions(this.getBaseUrl(req));
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('system/Subscription.read')
  @Get('Subscription/:id')
  async getSubscription(@Param('id') id: string) {
    return await this.fhirService.getSubscription(id);
  }

  @UseGuards(FhirAuthGuard)
  @FhirScope('system/Subscription.write')
  @Post('Subscription')
  async createSubscription(@Body() body: any) {
    return await this.fhirService.createSubscription(body);
  }

  // ==========================================
  // CDS HOOKS
  // ==========================================
  @Get('cds-services')
  getCdsServices() {
    return this.fhirService.getCdsServices();
  }

  @Post('cds-services/:id')
  @UseGuards(FhirAuthGuard)
  @FhirScope('patient/Patient.read')
  handleCdsHook(
    @Param('id') id: string,
    @Body() body: { context?: { patientId?: string | number } },
    @Req() req: Request,
  ) {
    const patientId = body.context?.patientId;
    const context = this.getPatientContext(req);
    if (context && String(patientId) !== String(context)) {
      throw new ForbiddenException('CDS patient does not match token context');
    }
    return this.fhirService.handleCdsHook(id, body);
  }
}
