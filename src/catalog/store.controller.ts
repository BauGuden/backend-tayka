import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { sessionCookie } from '../identity/services/access.service';
import { CreateStoreDto, PublishProductDto } from './dto/store.dto';
import {
  StoreSessionGuard,
  type StoreRequest,
} from './services/store-session.guard';
import { productPhotoLimit, StoreService } from './services/store.service';

@ApiTags('Tiendas')
@Controller('catalog')
export class StoreController {
  constructor(private readonly service: StoreService) {}

  @Get('mi-tienda')
  @Header('Cache-Control', 'private, no-store')
  @ApiCookieAuth(sessionCookie)
  @UseGuards(StoreSessionGuard)
  stores(@Req() request: StoreRequest) {
    return this.service.stores(request.taykaUserId);
  }

  @Post('mi-tienda')
  @ApiCookieAuth(sessionCookie)
  @UseGuards(StoreSessionGuard)
  @ApiOperation({
    summary: 'Registrar una tienda asociada a la cuenta de Tayka',
  })
  createStore(@Req() request: StoreRequest, @Body() input: CreateStoreDto) {
    return this.service.createStore(request.taykaUserId, input);
  }

  @Get('mi-tienda/:id/productos')
  @Header('Cache-Control', 'private, no-store')
  @ApiCookieAuth(sessionCookie)
  @UseGuards(StoreSessionGuard)
  products(
    @Req() request: StoreRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.products(request.taykaUserId, id);
  }

  @Post('mi-tienda/:id/productos')
  @ApiCookieAuth(sessionCookie)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Publicar un producto con una foto y una compra colectiva',
  })
  @UseGuards(StoreSessionGuard)
  @UseInterceptors(
    FileInterceptor('foto', {
      limits: {
        files: 1,
        fileSize: productPhotoLimit,
        fields: 9,
        fieldSize: 4096,
      },
    }),
  )
  publish(
    @Req() request: StoreRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() input: PublishProductDto,
    @UploadedFile() photo?: { buffer: Buffer },
  ) {
    return this.service.publish(request.taykaUserId, id, input, photo?.buffer);
  }

  @Get('imagenes/:id')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cache-Control', 'public, max-age=300')
  @ApiOperation({ summary: 'Ver una foto de un producto público' })
  async photo(@Param('id', ParseUUIDPipe) id: string) {
    const photo = await this.service.photo(id);
    return new StreamableFile(photo.contenido, {
      type: photo.mime,
      length: photo.contenido.length,
    });
  }
}
