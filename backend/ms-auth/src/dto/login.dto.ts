import { IsEmail, IsString } from 'class-validator';
import { EmailNormalizado } from './email';

export class LoginDto {
  @EmailNormalizado()
  @IsEmail()
  email: string;

  @IsString()
  password: string;
}
