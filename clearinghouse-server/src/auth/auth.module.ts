import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { ClearinghouseAuthGuard } from './auth.guard';
import { AuthService } from './auth.service';

@Global()
@Module({
  imports: [
    ConfigModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret =
          config.get<string>('CLEARINGHOUSE_JWT_SECRET') ||
          config.get<string>('JWT_SECRET') ||
          'saraya_clearinghouse_dev_jwt_secret_2026';
        return {
          secret,
          signOptions: { expiresIn: '12h' },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, ClearinghouseAuthGuard],
  exports: [AuthService, ClearinghouseAuthGuard, JwtModule],
})
export class AuthModule {}
