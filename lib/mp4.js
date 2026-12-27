import {
  Input, BlobSource, MP4, WEBM, MPEG_TS, ADTS, Output, BufferTarget, Mp4OutputFormat,
  EncodedPacketSink, EncodedVideoPacketSource, EncodedAudioPacketSource,
} from '../vendor/mediabunny.min.mjs';

// Copy encoded samples without requiring a browser decoder or re-encoding.
export async function combineMp4(files, signal) {
  const inputs = files.map(file => new Input({
    formats: [MP4, WEBM, MPEG_TS, ADTS], source: new BlobSource(new Blob(file.parts)),
  }));
  try {
    const video = await inputs[0].getPrimaryVideoTrack();
    const audio = await inputs.at(-1).getPrimaryAudioTrack();
    const tracks = [video, audio].filter(Boolean);
    if (tracks.length < files.length) throw new Error('Missing video or audio track');
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const entries = [];
    for (const track of tracks) {
      const codec = await track.getCodec();
      if (!codec) throw new Error('Unsupported MP4 codec');
      const source = track === video ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
      if (track === video) output.addVideoTrack(source);
      else output.addAudioTrack(source);
      entries.push({ track, source, start: await track.getFirstTimestamp() });
    }
    const offset = Math.min(...entries.map(e => e.start));
    await output.start();
    await Promise.all(entries.map(async ({ track, source }) => {
      let meta = { decoderConfig: await track.getDecoderConfig() };
      for await (const packet of new EncodedPacketSink(track).packets()) {
        signal.throwIfAborted();
        await source.add(packet.clone({ timestamp: packet.timestamp - offset }), meta);
        meta = undefined;
      }
      source.close();
      if (meta) throw new Error('Empty media track');
    }));
    await output.finalize();
    return { ext: 'mp4', mime: 'video/mp4', parts: [target.buffer] };
  } finally {
    inputs.forEach(input => input.dispose());
  }
}
