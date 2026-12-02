import { Body, Controller, Get, Headers, Post, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MinLength } from 'class-validator';
import {
  ClearinghouseAuthGuard,
  CurrentActor,
  PublicRoute,
} from './auth.guard';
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
  constructor(private readonly authService: AuthService) {}

  @Post('auth/login')
  @PublicRoute()
  login(@Body() dto: LoginDto) {
    return this.authService.loginUser(dto.username, dto.password);
  }

  @Get('auth/me')
  me(@CurrentActor() actor: ClearinghouseJwtPayload) {
    return this.authService.getActorProfile(actor);
  }

  @Post('oauth/token')
  @PublicRoute()
  token(
    @Body() dto: OAuthTokenDto,
    @Headers('x-ssl-client-verify') mtlsVerifyHeader?: string,
    @Headers('x-ssl-client-s-dn') mtlsSubjectDnHeader?: string,
  ) {
    return this.authService.issueOAuthClientToken({
      clientId: dto.client_id,
      clientSecret: dto.client_secret,
      scope: dto.scope,
      mtlsVerifyHeader,
      mtlsSubjectDnHeader,
    });
  }
}
