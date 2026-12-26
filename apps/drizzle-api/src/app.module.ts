import { Module } from '@nestjs/common';
import { DrizzleService } from './drizzle.service';
import { BenchController } from './bench.controller';
import { PreparedController } from './prepared.controller';

@Module({
  providers: [DrizzleService],
  controllers: [BenchController, PreparedController],
})
export class AppModule {}
