FROM python:3.12-slim

# ffmpeg：音频转 16kHz 与时长探测（云端语音 API 模式也会用到 ffprobe）
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server ./server
COPY web ./web
COPY start.sh PRODUCT.md README.md ./

ENV HOST=0.0.0.0 \
    PORT=18790 \
    KOUBO_ASR_MODE=cloud_api

# SQLite 数据库、上传录音都在 /app/storage，挂卷持久化
VOLUME ["/app/storage"]
EXPOSE 18790

CMD ["python", "server/app.py", "--host", "0.0.0.0", "--port", "18790"]
