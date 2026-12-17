package org.pstpn.corona

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.*

val Sky = Color(0xFF83CFFF)
val Jade = Color(0xFF69E4B7)
val Rose = Color(0xFFFF9DAF)
val Iris = Color(0xFFA4AFFF)
val Coal = Color(0xFF09090E)
val Pearl = Color(0xFFE5E9F4)
val Snow = Color(0xFFF8F8FC)
val Quiet = Color(0xFFBBC1CE)
val Panel = Color(0xFF191B22)
val Line = Color(0xFF343845)
val tones =
    listOf(
        Pearl,
        Color(0xFF9FE8C7),
        Color(0xFF9ED3FF),
        Color(0xFFB5B9FF),
        Color(0xFFFFA59C),
        Color(0xFFFFDD82),
    )
val scheme =
    darkColorScheme(
        primary = Pearl,
        onPrimary = Coal,
        primaryContainer = Color(0xFF343E50),
        onPrimaryContainer = Pearl,
        secondary = Pearl,
        secondaryContainer = Color(0xFF323B49),
        onSecondaryContainer = Pearl,
        surface = Coal,
        onSurface = Snow,
        surfaceContainer = Panel,
        background = Coal,
        onBackground = Snow,
        onSurfaceVariant = Quiet,
        outline = Color(0xFF747C91),
        outlineVariant = Line,
    )

@Composable
fun Brand() {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(9.dp),
    ) {
        Icon(
            painter = androidx.compose.ui.res.painterResource(R.drawable.rays),
            contentDescription = null,
            modifier = Modifier.size(31.dp).scale(1.65f),
            tint = Color.Unspecified,
        )
        Text("Corona", fontSize = 24.sp, fontWeight = FontWeight.SemiBold, letterSpacing = (-.8).sp)
    }
}

@Composable
fun Face(value: String, id: Long, size: Int = 36) {
    val tint = tones[(id % 6).toInt()]
    Box(
        Modifier.size(size.dp).background(tint.copy(.18f), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            value.trim().split(" ").take(2).map { it.take(1) }.joinToString("").uppercase(),
            color = tint,
            maxLines = 1,
            fontSize = (size * .34).sp,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Composable
fun Field(
    label: String,
    value: String,
    change: (String) -> Unit,
    secret: Boolean = false,
    lines: Int = 1,
) {
    OutlinedTextField(
        value,
        change,
        Modifier.fillMaxWidth(),
        label = { Text(label) },
        singleLine = lines == 1,
        maxLines = lines,
        keyboardOptions =
            KeyboardOptions(
                keyboardType = if (secret) KeyboardType.Password else KeyboardType.Text,
                autoCorrectEnabled = false,
            ),
        shape = RoundedCornerShape(15.dp),
        visualTransformation =
            if (secret) PasswordVisualTransformation() else VisualTransformation.None,
    )
}

@Composable
fun Primary(label: String, ready: Boolean = true, tap: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val scale =
        animateFloatAsState(
            if (pressed) .976f else 1f,
            spring(dampingRatio = .84f, stiffness = 710f),
            label = "Press",
        )
    Button(
        interactionSource = interaction,
        onClick = tap,
        enabled = ready,
        shape = RoundedCornerShape(14.dp),
        modifier =
            Modifier.fillMaxWidth().heightIn(min = 52.dp).graphicsLayer {
                scaleX = scale.value
                scaleY = scale.value
            },
    ) {
        Text(label, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.width(10.dp))
        Icon(Icons.AutoMirrored.Outlined.ArrowForward, null)
    }
}

@Composable
fun AppSymbol(tab: Destination) {
    val tint = tab.accent
    if (tab == Destination.Calls) {
        Icon(Icons.Outlined.Phone, null, tint = tint)
        return
    }
    Canvas(Modifier.size(24.dp)) {
        val ratio = size.width / 24
        val stroke = Stroke(width = 1.8f * ratio, cap = StrokeCap.Round, join = StrokeJoin.Round)
        fun p(x: Int, y: Int) = Offset(x * ratio, y * ratio)
        fun ln(x: Int, y: Int, u: Int, v: Int) =
            drawLine(tint, p(x, y), p(u, v), 1.8f * ratio, StrokeCap.Round)
        fun box(x: Int, y: Int, w: Int, h: Int) =
            drawRoundRect(
                tint,
                p(x, y),
                Size(w * ratio, h * ratio),
                CornerRadius(3 * ratio),
                style = stroke,
            )
        when (tab) {
            Destination.Spaces ->
                for (x in listOf(9, 15)) rotate(32f, p(x, 12)) {
                    drawOval(tint, p(x - 6, 3), Size(12 * ratio, 18 * ratio), style = stroke)
                }
            Destination.Chat -> {
                box(3, 4, 18, 15)
                ln(6, 19, 5, 22)
                ln(5, 22, 10, 19)
                ln(8, 10, 16, 10)
                ln(8, 14, 13, 14)
            }
            Destination.Drive -> {
                box(2, 7, 20, 13)
                ln(3, 11, 21, 11)
                ln(3, 8, 4, 4)
                ln(4, 4, 10, 4)
                ln(10, 4, 13, 7)
            }
            else -> {
                box(3, 5, 18, 16)
                ln(4, 10, 20, 10)
                ln(8, 3, 8, 7)
                ln(16, 3, 16, 7)
                ln(9, 15, 12, 15)
            }
        }
    }
}
