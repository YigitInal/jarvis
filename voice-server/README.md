# AREM'in kendi sesi (Chatterbox, bilgisayarında, ücretsiz)

Bu klasör, AREM'e istediğin sesi veren küçük bir ses sunucusu içerir.
[Chatterbox Multilingual](https://github.com/resemble-ai/chatterbox) (Resemble AI, açık kaynak)
10-20 saniyelik bir kayıttan sesi kopyalar ve Türkçe konuşur. Her şey senin
bilgisayarında çalışır; internet yalnızca ilk kurulumda model indirmek için gerekir.

**Gerekenler:** NVIDIA ekran kartı (RTX 4050 Laptop yeterli), yaklaşık 10 GB boş disk,
[Python 3.11](https://www.python.org/downloads/release/python-3119/)
(kurarken "Add python.exe to PATH" kutusunu işaretle).

## 1. Kurulum (bir kez)

`voice-server` klasöründeki **`kur.bat`** dosyasına çift tıkla. 10-15 dakika
sürebilir. Sonunda "Ekran karti: NVIDIA GeForce RTX 4050 ..." yazmalı.
"BULUNAMADI" yazarsa NVIDIA sürücünü güncelle.

## 2. Ses kaydı (isteğe bağlı)

Kayıt koymazsan Chatterbox'ın kendi hazır sesi kullanılır. Başka bir ses
istiyorsan:

- 10-20 saniye, tek kişi, arka plan gürültüsü ve müzik olmadan, normal hızda Türkçe konuşma.
- Windows'ta **Ses Kaydedici** uygulamasıyla kaydedebilirsin. Ayarlar'dan kayıt biçimini **WAV** yap.
- Dosyayı bu klasöre **`arem-ses.wav`** adıyla koy.
- Yalnızca kendi sesini ya da izni olan birinin sesini kullan.

## 3. Çalıştırma

1. **`baslat.bat`** dosyasına çift tıkla. İlk seferde model indirilir (birkaç GB).
   "hazır: http://127.0.0.1:8790" yazınca hazırdır. Bu pencereyi açık bırak.
2. Ayrı bir pencerede AREM'i her zamanki gibi başlat: `npm start`.

AREM ses sunucusunu kendisi bulmaya çalışır. Bulamazsa, jarvis klasöründe
`.env.local` adlı bir dosya oluştur (yoksa) ve içine şu satırı yaz:

```
JARVIS_TTS=chatterbox
```

Bu ayar kalıcıdır, her seferinde yazman gerekmez. Ses sunucusu
kapalıysa ya da hata verirse AREM otomatik olarak ücretsiz Edge sesine (Ahmet) döner.

## Ayarlar

`baslat.bat`'a ek seçenek verebilirsin, örneğin `baslat.bat --exaggeration 0.7`:

| Seçenek | Varsayılan | Ne yapar |
|---|---|---|
| `--exaggeration` | 0.5 | Duygu/ifade. 0.3 daha sakin, 0.7 daha canlı |
| `--cfg-weight` | 0.5 | Tempo. 0.3 daha yavaş ve tok |
| `--temperature` | 0.8 | Çeşitlilik. Düşürünce daha tutarlı |
| `--port` | 8790 | Değiştirirsen AREM'e `JARVIS_CHATTERBOX_URL` ile bildir |

AREM'in bu sesi kullanmasını zorlamak için `JARVIS_TTS=chatterbox`, hiç
kullanmamasını istersen `JARVIS_TTS=edge` ayarla.

## Bilmen gerekenler

- Her cümle ekran kartında yaklaşık 1-3 saniyede üretilir. AREM bir sonraki
  cümleyi önceden hazırladığı için genelde fark edilmez, ama ilk cümleden önce
  kısa bir bekleme olabilir.
- Chatterbox ürettiği sese duyulmayan bir filigran ekler (Resemble AI'ın Perth filigranı).
