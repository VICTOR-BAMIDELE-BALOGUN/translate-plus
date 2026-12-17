package expo.modules.liveoverlay

import kotlin.math.abs
import kotlin.math.ln
import kotlin.math.sqrt

/**
 * Tells speakers apart by their voice, without any model or network: each 100 ms of speech gives
 * a pitch and a brightness (how high the voice's energy sits), and every finished sentence is
 * matched to the nearest voice heard before, up to [MAX] voices.
 *
 * Reliable when the voices differ (a man and a woman, an adult and a child); two similar voices
 * can be taken for one. It is a best guess shown as a colour and a number, never more than that.
 */
class Speakers(private val rate: Int) {
  companion object {
    const val MAX = 5
    // a new voice needs to be at least this far from every known one (in semitones of pitch,
    // with brightness weighted in): about a fifth apart, the usual gap between two people
    private const val NEW_VOICE = 4.5
    private const val MIN_VOICED = 4 // 0.4 s of voiced speech before a sentence counts
  }

  private class Voice(var pitch: Double, var bright: Double, var count: Int)

  private val voices = mutableListOf<Voice>()
  private val pitches = ArrayList<Double>()
  private val brights = ArrayList<Double>()
  private var last: Int? = null

  /** One buffer of 16-bit mono audio, called from the audio thread. */
  @Synchronized
  fun feed(buf: ByteArray, n: Int, loud: Boolean) {
    if (!loud) return
    val samples = n / 2
    if (samples < rate / 20) return
    val x = DoubleArray(samples) { i -> ((buf[2 * i + 1].toInt() shl 8) or (buf[2 * i].toInt() and 0xff)).toShort().toDouble() }
    val f0 = pitchOf(x) ?: return
    pitches.add(12 * ln(f0 / 100.0) / ln(2.0)) // semitones above 100 Hz
    brights.add(brightness(x))
  }

  /** The voice speaking right now, as a guess that does not change what was learned. */
  @Synchronized
  fun guess(): Int? {
    if (pitches.size < MIN_VOICED) return last
    val (p, b) = summary()
    return nearest(p, b)?.takeIf { it.second < NEW_VOICE }?.first ?: last
  }

  /** A sentence has ended: decide who said it (0-based), learn from it, and start the next one. */
  @Synchronized
  fun finishSentence(): Int? {
    if (pitches.size < MIN_VOICED) {
      pitches.clear(); brights.clear()
      return last
    }
    val (p, b) = summary()
    pitches.clear(); brights.clear()
    val near = nearest(p, b)
    val who = if (near == null || (near.second >= NEW_VOICE && voices.size < MAX)) {
      voices.add(Voice(p, b, 1))
      voices.size - 1
    } else {
      val v = voices[near.first]
      // follow the voice slowly, so one odd sentence does not move it far
      val w = 1.0 / minOf(v.count + 1, 8)
      v.pitch += (p - v.pitch) * w
      v.bright += (b - v.bright) * w
      v.count++
      near.first
    }
    last = who
    return who
  }

  @Synchronized
  fun reset() {
    voices.clear(); pitches.clear(); brights.clear(); last = null
  }

  private fun summary(): Pair<Double, Double> = median(pitches) to median(brights)

  private fun nearest(p: Double, b: Double): Pair<Int, Double>? =
    voices.indices.map { i -> i to (abs(voices[i].pitch - p) + 2.0 * abs(voices[i].bright - b)) }.minByOrNull { it.second }

  private fun median(v: List<Double>): Double {
    val s = v.sorted()
    return if (s.size % 2 == 1) s[s.size / 2] else (s[s.size / 2 - 1] + s[s.size / 2]) / 2
  }

  /** Fundamental frequency by normalised autocorrelation, 70–400 Hz; null when not voiced. */
  private fun pitchOf(x: DoubleArray): Double? {
    val minLag = rate / 400
    val maxLag = rate / 70
    if (x.size < maxLag * 2) return null
    val mean = x.average()
    for (i in x.indices) x[i] -= mean
    var energy = 0.0
    for (v in x) energy += v * v
    if (energy <= 0) return null
    var bestLag = -1
    var best = 0.0
    val len = x.size - maxLag
    for (lag in minLag..maxLag) {
      var sum = 0.0
      var e1 = 0.0
      var e2 = 0.0
      for (i in 0 until len) {
        val a = x[i]
        val b = x[i + lag]
        sum += a * b
        e1 += a * a
        e2 += b * b
      }
      val r = sum / sqrt(e1 * e2 + 1e-9)
      if (r > best) {
        best = r
        bestLag = lag
      }
    }
    // weakly periodic sound is noise or music, not a voice
    return if (best > 0.5 && bestLag > 0) rate.toDouble() / bestLag else null
  }

  /** The share of the signal's change that is fast: higher for brighter, thinner voices (0–1). */
  private fun brightness(x: DoubleArray): Double {
    var diff = 0.0
    var all = 0.0
    for (i in 1 until x.size) {
      val d = x[i] - x[i - 1]
      diff += d * d
      all += x[i] * x[i]
    }
    return if (all > 0) sqrt(diff / all) / 2.0 else 0.0
  }
}
