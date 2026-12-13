/** Workbench portrait delivery centers the finished square and adds white padding. */
export async function portraitFromSquare(square: Blob): Promise<Blob> {
  const image = await createImageBitmap(square);
  try {
    const canvas = new OffscreenCanvas(750, 1000);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('无法创建竖图画布');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, 750, 1000);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 125, 750, 750);
    return await canvas.convertToBlob({type:'image/png'});
  } finally {
    image.close();
  }
}

