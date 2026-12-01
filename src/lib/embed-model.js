// 사진 → 임베딩(512개 숫자) 계산. 상품 쪽(src/embed.js)과 시험이 같이 쓴다. 화면(web)도 같은 모델·같은 정규화를 써야 비교가 맞다.
// 모델: MobileCLIP S0(Xenova/mobileclip_s0) 이미지 부분, fp16(23MB). 결과는 길이 1로 맞춘다(코사인 유사도 = 내적).
import { AutoProcessor, CLIPVisionModelWithProjection, RawImage, env } from '@huggingface/transformers';

export const MODEL_ID = 'Xenova/mobileclip_s0';
env.allowLocalModels = false;

let loaded = null;
export async function loadModel() {
  if (!loaded) {
    loaded = (async () => {
      const processor = await AutoProcessor.from_pretrained(MODEL_ID);
      const model = await CLIPVisionModelWithProjection.from_pretrained(MODEL_ID, { dtype: 'fp16' }); // q8(12MB)은 결과가 망가짐(니트↔니트 0.02) → fp16(23MB, 니트↔니트 0.90)
      return { processor, model };
    })();
  }
  return loaded;
}

const unit = (arr) => { let s = 0; for (const x of arr) s += x * x; const n = Math.sqrt(s) || 1; return Array.from(arr, (x) => x / n); };

// 이미지(주소 또는 Blob) → 길이 1인 숫자 배열
export async function embedImage(src) {
  const { processor, model } = await loadModel();
  const image = await RawImage.read(src);
  const inputs = await processor(image);
  const { image_embeds } = await model(inputs);
  return unit(image_embeds.data);
}

export const cosine = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d += a[i] * b[i]; return d; };
