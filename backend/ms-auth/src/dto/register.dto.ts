import { IsEmail, IsString, MinLength, MaxLength } from 'class-validator';
import { EmailNormalizado } from './email';

export class RegisterDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  nombre: string;

  @EmailNormalizado()
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(6)
  @MaxLength(100)
  password: string;
}
