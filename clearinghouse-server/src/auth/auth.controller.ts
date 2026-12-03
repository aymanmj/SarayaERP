import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MinLength } from 'class-validator';
import {
  ClearinghouseAuthGuard,
  CurrentActor,
  PublicRoute,
} from './auth.guard';
import type { Request } from 'express';
import { ClearinghouseRateLimits } from '../common/rate-limit';
import { AuthService } from './auth.service';
import type { ClearinghouseJwtPayload } from './auth.types';

class LoginDto {
  @IsString()
  @MinLength(2)
  username!: string;

  @IsString()
  @MinLength(4)
  password!: string;
}

class OAuthTokenDto {
  @IsString()
  client_id!: string;

  @IsString()
  client_secret!: string;

  @IsOptional()
  @IsString()
  grant_type?: string;

  @IsOptional()
  @IsString()
  scope?: string;
}

@Controller()
@UseGuards(ClearinghouseAuthGuard)
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly limits: ClearinghouseRateLimits,
  ) {}

  @Post('auth/login')
  @PublicRoute()
  async login(@Body() dto: LoginDto, @Req() req: Request) {
    await this.limits.auth('login-ip', req.ip ?? 'unknown', 60);
    await this.limits.auth(
      'login-account',
      dto.username.trim().toLowerCase(),
      5,
    );
    return this.authService.loginUser(dto.username, dto.password);
  }

  @Get('auth/me')
  me(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.authService.getActorProfile(actor);
  }

  @Post('oauth/token')
  @PublicRoute()
  async token(
    @Req() req: Request,
    @Body() dto: OAuthTokenDto,
    @Headers('x-ssl-client-verify') mtlsVerifyHeader?: string,
    @Headers('x-ssl-client-s-dn') mtlsSubjectDnHeader?: string,
  ) {
    await this.limits.auth('token-ip', req.ip ?? 'unknown', 120);
    return this.authService.issueOAuthClientToken({
      clientId: dto.client_id,
      clientSecret: dto.client_secret,
      scope: dto.scope,
      mtlsVerifyHeader,
      mtlsSubjectDnHeader,
    });
  }
}
